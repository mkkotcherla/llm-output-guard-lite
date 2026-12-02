from __future__ import annotations

import asyncio
import codecs
import hashlib
import hmac
import re
import time
from copy import deepcopy
from typing import TYPE_CHECKING
from uuid import uuid4

from ._inspect import MEDIA_LIMIT, utf16_length, utf8
from ._types import (
    Decision, OutputGuardBlockedError, OutputGuardConfigurationError, OutputGuardResult,
    StreamInfo, StreamStatus, StreamSummary, StreamUpdate, Violation,
)

if TYPE_CHECKING:
    from ._core import OutputGuard

StreamChunk = str | bytes | bytearray | memoryview
_HIGH_SURROGATE = re.compile(r"[\ud800-\udbff]")


class StreamSession:
    def __init__(self, guard: OutputGuard, strategy: str, plugins: bool):
        self._guard = guard
        self._strategy = strategy
        self._plugins = plugins
        self._decoder = codecs.getincrementaldecoder("utf-8")(errors="strict")
        secret = guard._fingerprint_secret
        self._hmac = hmac.new(utf8(secret), digestmod=hashlib.sha256) if secret is not None else None
        self._started = time.perf_counter()
        self._summary: StreamSummary | None = None
        self._flushing: asyncio.Task[StreamUpdate] | None = None
        self._encoding = ""
        self._carried = ""
        self._parts: list[str] = []
        self._units = 0
        self._html_tail = False
        self._input_bytes = self._encoded_bytes = self._emitted_bytes = 0
        self._decision: Decision = "ALLOW"
        self._hypothetical: Decision = "ALLOW"
        self._violations: list[Violation] = []
        self._reported: set[tuple[str, str]] = set()

    @property
    def summary(self) -> StreamSummary | None:
        return deepcopy(self._summary)

    def _add(self, finding: Violation) -> None:
        key = (finding["code"], finding["validator"])
        if len(self._violations) < self._guard._max_violations and key not in self._reported:
            self._reported.add(key)
            self._violations.append(finding)

    def _merge(self, result: OutputGuardResult) -> None:
        for finding in result["violations"]:
            self._add(finding)
        if result["decision"] != "ALLOW":
            self._decision = result["decision"]
        if "hypotheticalDecision" in result:
            self._hypothetical = result["hypotheticalDecision"]

    def _finish(self, status: StreamStatus, code: str | None = None) -> StreamSummary:
        if self._summary is not None:
            return self._summary
        if code:
            self._add({"code": code, "validator": "stream", "severity": "HIGH"})
        self._parts.clear()
        self._carried = ""
        if status != "COMPLETED":
            self._decision = self._hypothetical = "BLOCK"
        result: OutputGuardResult = {
            "allowed": self._decision != "BLOCK", "decision": self._decision,
            "sanitizedOutput": "", "violations": self._violations,
            "auditId": str(uuid4()), "latencyMs": (time.perf_counter() - self._started) * 1000,
        }
        stream: StreamInfo = {
            "status": status, "inputBytes": self._input_bytes, "emittedBytes": self._emitted_bytes,
            "partialEmission": status != "COMPLETED" and self._emitted_bytes > 0,
        }
        summary: StreamSummary = {
            "allowed": result["allowed"], "decision": result["decision"],
            "violations": deepcopy(result["violations"]), "auditId": result["auditId"],
            "latencyMs": result["latencyMs"], "stream": stream,
        }
        if self._guard._mode == "SHADOW_AUDIT":
            summary["hypotheticalDecision"] = result["hypotheticalDecision"] = self._hypothetical
        self._summary = summary
        digest = self._hmac.hexdigest() if status == "COMPLETED" and self._hmac is not None else None
        self._guard._audit(result, digest, stream)
        return summary

    def _emit(self, output: str) -> bool:
        size = len(utf8(output))
        if self._emitted_bytes + size > self._guard._max_bytes:
            return False
        self._emitted_bytes += size
        return True

    def _block(self, code: str, output: str = "") -> StreamUpdate:
        return {"output": output, "summary": deepcopy(self._finish("BLOCKED", code))}

    def _accept(self, text: str) -> StreamUpdate:
        data = utf8(text)
        if self._input_bytes + len(data) > self._guard._max_bytes:
            return self._block("STREAM_LIMIT")
        self._input_bytes += len(data)
        if self._hmac is not None:
            self._hmac.update(data)
        if self._strategy != "INCREMENTAL":
            if text:
                self._parts.append(text)
            if self._strategy == "PASSTHROUGH_AUDIT":
                self._emit(text)
                return {"output": text}
            return {"output": ""}

        emitted: list[str] = []
        start = 0
        while start < len(text):
            newline = -1 if self._html_tail else text.find("\n", start)
            end = len(text) if newline == -1 else newline + 1
            part = text[start:end]
            self._html_tail = self._html_tail or "<" in part
            self._units += utf16_length(part)
            if self._units > MEDIA_LIMIT:
                return self._block("STREAM_LIMIT", "".join(emitted))
            self._parts.append(part)
            start = end
            if newline == -1 or self._html_tail:
                continue
            result, _ = self._guard._inspect("".join(self._parts))
            self._parts.clear()
            self._units = 0
            self._merge(result)
            if not result["allowed"]:
                return {"output": "".join(emitted), "summary": deepcopy(self._finish("BLOCKED"))}
            if not self._emit(result["sanitizedOutput"]):
                return self._block("STREAM_LIMIT", "".join(emitted))
            emitted.append(result["sanitizedOutput"])
        return {"output": "".join(emitted)}

    def push(self, chunk: StreamChunk) -> StreamUpdate:
        if self._summary is not None or self._flushing is not None:
            raise TypeError("Stream is finalizing or finalized")
        if isinstance(chunk, str):
            if not chunk:
                return {"output": ""}
            if self._encoding == "bytes":
                return self._block("STREAM_INPUT")
            if len(chunk) > self._guard._max_bytes:
                return self._block("STREAM_LIMIT")
            self._encoding = "string"
            text = self._carried + chunk
            self._carried = ""
            if "\ud800" <= text[-1] <= "\udbff":
                self._carried, text = text[-1], text[:-1]
            if len(text) >= 2 and _HIGH_SURROGATE.search(text):
                text = text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")
            return self._accept(text)
        if not isinstance(chunk, (bytes, bytearray, memoryview)):
            return self._block("STREAM_INPUT")
        size = chunk.nbytes if isinstance(chunk, memoryview) else len(chunk)
        if not size:
            return {"output": ""}
        if self._encoding == "string":
            return self._block("STREAM_INPUT")
        if self._encoded_bytes + size > self._guard._max_bytes:
            return self._block("STREAM_LIMIT")
        self._encoded_bytes += size
        self._encoding = "bytes"
        try:
            text = self._decoder.decode(bytes(chunk), final=False)
        except UnicodeError:
            return self._block("STREAM_INPUT")
        return self._accept(text)

    def _tail(self) -> StreamUpdate:
        text = self._carried
        self._carried = ""
        if self._encoding == "bytes":
            try:
                text = self._decoder.decode(b"", final=True)
            except UnicodeError:
                return self._block("STREAM_INPUT")
        return self._accept(text)

    def _complete(self, tail: str, result: OutputGuardResult) -> StreamUpdate:
        if self._summary is not None:
            return {"output": "", "summary": deepcopy(self._summary)}
        self._merge(result)
        if not result["allowed"]:
            return {"output": tail, "summary": deepcopy(self._finish("BLOCKED"))}
        output = "" if self._strategy == "PASSTHROUGH_AUDIT" else result["sanitizedOutput"]
        if not self._emit(output):
            return self._block("STREAM_LIMIT", tail)
        return {"output": tail + output, "summary": deepcopy(self._finish("COMPLETED"))}

    def flush(self) -> StreamUpdate:
        if self._summary is not None:
            return {"output": "", "summary": deepcopy(self._summary)}
        if self._plugins or self._flushing is not None:
            raise OutputGuardConfigurationError("Use flush_async with plugins or an active async flush")
        last = self._tail()
        if "summary" in last:
            return last
        result, _ = self._guard._inspect("".join(self._parts))
        return self._complete(last["output"], result)

    async def _async_flush(self) -> StreamUpdate:
        last = self._tail()
        if "summary" in last:
            return last
        output = "".join(self._parts)
        result = await self._guard._inspect_async(output) if self._strategy == "BUFFERED" else self._guard._inspect(output)[0]
        return self._complete(last["output"], result)

    async def flush_async(self) -> StreamUpdate:
        if self._summary is not None:
            return {"output": "", "summary": deepcopy(self._summary)}
        first = self._flushing is None
        if self._flushing is None:
            self._flushing = asyncio.create_task(self._async_flush())
        try:
            finalized = await asyncio.shield(self._flushing)
        except asyncio.CancelledError:
            if self._flushing.cancelled() and self._summary is not None:
                return {"output": "", "summary": deepcopy(self._summary)}
            if first and self._summary is None:
                self.abort()
            raise
        if first:
            return finalized
        return {"output": "", "summary": deepcopy(finalized["summary"])}

    def abort(self) -> StreamSummary:
        if self._summary is None:
            summary = self._finish("ABORTED", "STREAM_ABORTED")
            if self._flushing is not None and not self._flushing.done():
                self._flushing.cancel()
            return deepcopy(summary)
        return deepcopy(self._summary)


def enforce(update: StreamUpdate) -> None:
    if "summary" in update and not update["summary"]["allowed"]:
        summary = update["summary"]
        result: OutputGuardResult = {
            "allowed": False, "decision": "BLOCK", "sanitizedOutput": "",
            "violations": summary["violations"], "auditId": summary["auditId"], "latencyMs": summary["latencyMs"],
        }
        if "hypotheticalDecision" in summary:
            result["hypotheticalDecision"] = summary["hypotheticalDecision"]
        raise OutputGuardBlockedError(result)
