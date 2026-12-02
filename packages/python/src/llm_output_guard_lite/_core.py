from __future__ import annotations

import asyncio
import hashlib
import hmac
import inspect
import itertools
import json
import time
from collections.abc import AsyncIterable, AsyncIterator, Iterable, Iterator, Mapping
from copy import deepcopy
from datetime import datetime, timezone
from threading import Lock
from typing import Any, cast
from uuid import uuid4

from ._config import MAX_BYTES, MAX_VIOLATIONS, configure
from ._inspect import LABELS, Hit, text_hits, url_hits, utf8
from ._json import MAX_DEPTH, JsonRepair, number_text, parse_json, serialize, valid
from ._stream import StreamChunk, StreamSession, enforce
from ._types import (
    AuditMetadata, Decision, Mode, OutputGuardBlockedError,
    OutputGuardConfigurationError, OutputGuardResult, StreamInfo, Violation,
)


def _consume(task: asyncio.Future[Any]) -> None:
    if not task.cancelled():
        task.exception()


class OutputGuard:
    def __init__(self, config: Mapping[str, Any] | None = None):
        self._policy = configure(config)
        self._mode: Mode = self._policy.get("mode", "REDACT")
        self._max_bytes: int = self._policy.get("maxBytes", MAX_BYTES)
        self._depth: int = self._policy.get("maxDepth", MAX_DEPTH)
        self._max_violations: int = self._policy.get("maxViolations", MAX_VIOLATIONS)
        self._audit_pending = False
        self._audit_lock = Lock()

    @property
    def _fingerprint_secret(self) -> str | None:
        audit = self._policy["audit"]
        return cast(str | None, audit.get("fingerprintSecret")) if audit is not None else None

    def _fits(self, text: str) -> bool:
        return len(text) <= self._max_bytes and len(utf8(text)) <= self._max_bytes

    def repair_json(self, output: str) -> JsonRepair:
        if not isinstance(output, str):
            raise TypeError("Expected a string")
        return parse_json(output, self._policy.get("json", {}), self._max_bytes, self._depth)

    def _audit(self, result: OutputGuardResult, digest: str | None = None, stream: StreamInfo | None = None) -> None:
        audit = self._policy["audit"]
        if audit is None:
            return
        with self._audit_lock:
            if self._audit_pending:
                return
            self._audit_pending = True
        event: AuditMetadata = {
            "allowed": result["allowed"], "decision": result["decision"],
            "violations": deepcopy(result["violations"]), "auditId": result["auditId"],
            "latencyMs": result["latencyMs"], "mode": self._mode,
            "timestamp": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        }
        if "hypotheticalDecision" in result:
            event["hypotheticalDecision"] = result["hypotheticalDecision"]
        if "requestId" in audit:
            event["requestId"] = audit["requestId"]
        if digest is not None:
            event["fingerprint"] = digest
        if stream is not None:
            event["stream"] = stream.copy()

        def release() -> None:
            with self._audit_lock:
                self._audit_pending = False

        def completed(task: asyncio.Future[Any]) -> None:
            release()
            _consume(task)

        try:
            pending = audit["callback"](event)
            if inspect.isawaitable(pending):
                try:
                    asyncio.get_running_loop()
                except RuntimeError:
                    if inspect.iscoroutine(pending):
                        pending.close()
                else:
                    asyncio.ensure_future(pending).add_done_callback(completed)
                    return
        except (Exception, asyncio.CancelledError):
            pass
        release()

    def _fingerprint(self, output: object) -> str | None:
        secret = self._fingerprint_secret
        if secret is not None and isinstance(output, str) and self._fits(output):
            return hmac.new(utf8(secret), utf8(output), hashlib.sha256).hexdigest()
        return None

    def _inspect(self, output: object) -> tuple[OutputGuardResult, bool]:
        start = time.perf_counter()
        p = self._policy
        rules = p.get("rules", {})
        violations: list[Violation] = []
        reported: set[str] = set()
        blocked = redacted = hard = failed = False
        sanitized = ""

        def add(code: str, validator: str, severity: str = "HIGH") -> None:
            if code not in reported and len(violations) < self._max_violations:
                reported.add(code)
                violations.append({"code": code, "severity": severity, "validator": validator})

        def enabled(code: str) -> bool:
            return rules.get(code, {}).get("enabled") is not False

        def scan(text: str, key: bool = False) -> str:
            nonlocal blocked, redacted, hard
            spans: list[Hit] = []
            for hit in itertools.chain(text_hits(text, p), url_hits(text, p, enabled)):
                if not enabled(hit.code):
                    continue
                rule = rules.get(hit.code, {})
                entropy = hit.code == "URL_ENTROPY"
                default = "AUDIT" if entropy else "BLOCK" if self._mode == "BLOCK" or hit.code == "EXTERNAL_MEDIA" else "REDACT"
                action = rule.get("action", default)
                add(hit.code, "url" if hit.code.startswith("URL_") or hit.code == "EXTERNAL_MEDIA" else "text",
                    rule.get("severity", "LOW" if entropy else "HIGH"))
                if action == "AUDIT":
                    continue
                if action == "BLOCK" or key or hit.unsafe:
                    blocked = True
                elif not blocked:
                    if len(spans) >= 8192:
                        add("BYTE_LIMIT", "resource")
                        hard = blocked = True
                    else:
                        spans.append(hit)
            if blocked or not spans:
                return text
            spans.sort(key=lambda hit: (hit.start, -hit.end))
            clusters: list[Hit] = []
            for hit in spans:
                if clusters and hit.start < clusters[-1].end:
                    clusters[-1].end = max(clusters[-1].end, hit.end)
                else:
                    clusters.append(hit)
            previous = 0
            parts: list[str] = []
            for cluster in clusters:
                parts.extend((text[previous:cluster.start], rules.get(cluster.code, {}).get("label", LABELS[cluster.code])))
                previous = cluster.end
            parts.append(text[previous:])
            redacted = True
            return "".join(parts)

        def structured(value: Any) -> Any:
            if isinstance(value, str):
                return scan(value)
            if isinstance(value, list):
                return [structured(item) for item in value]
            if isinstance(value, dict):
                result = {}
                indices = sorted((k for k in value if k.isascii() and k.isdigit() and len(k) <= 10
                                  and str(int(k)) == k and int(k) < 4294967295), key=int)
                for key in dict.fromkeys([*indices, *value]):
                    scan(key, True)
                    result[key] = structured(value[key])
                return result
            if type(value) in (int, float):
                scan(number_text(value), True)
            return value

        try:
            if not isinstance(output, str):
                add("INPUT_TYPE", "resource")
                hard = True
            elif not self._fits(output):
                add("BYTE_LIMIT", "resource")
                hard = True
            elif "json" in p:
                repaired = self.repair_json(output)
                if not repaired["valid"]:
                    add("JSON_INVALID", "json")
                    blocked = True
                    hard = not repaired["parsed"]
                else:
                    data = structured(json.loads(repaired["output"]))
                    if not valid(data, p["json"]):
                        add("JSON_INVALID", "json")
                        blocked = True
                    redacted = redacted or repaired["repaired"]
                    sanitized = serialize(data) if redacted else output
                    if not blocked and not parse_json(sanitized, {}, self._max_bytes, self._depth)["valid"]:
                        add("JSON_INVALID", "json")
                        blocked = True
            else:
                sanitized = scan(output)
            if not self._fits(sanitized):
                add("BYTE_LIMIT", "resource")
                hard = True
        except Exception:
            add("VALIDATOR_FAILURE", "engine")
            failed = True
            blocked = blocked or p.get("failMode") != "AUDIT"
            sanitized = output if isinstance(output, str) and self._fits(output) else ""
        hypothetical: Decision = "BLOCK" if hard or blocked else "REDACT" if redacted else "ALLOW"
        decision: Decision = "ALLOW" if self._mode == "SHADOW_AUDIT" and not hard and not failed else hypothetical
        result: OutputGuardResult = {
            "allowed": decision != "BLOCK", "decision": decision, "violations": violations,
            "sanitizedOutput": "" if decision == "BLOCK" else cast(str, output) if self._mode == "SHADOW_AUDIT" else sanitized,
            "auditId": str(uuid4()), "latencyMs": (time.perf_counter() - start) * 1000,
        }
        if self._mode == "SHADOW_AUDIT":
            result["hypotheticalDecision"] = hypothetical
        return result, hard

    def check(self, output: object) -> OutputGuardResult:
        if self._policy["plugins"]:
            raise OutputGuardConfigurationError("Use check_async with plugins")
        result, _ = self._inspect(output)
        self._audit(result, self._fingerprint(output))
        return result

    @staticmethod
    async def _plugin(plugin: Mapping[str, Any], output: str) -> Any:
        signal = asyncio.Event()

        async def execute() -> Any:
            value = plugin["validate"]({"output": output, "signal": signal})
            return await value if inspect.isawaitable(value) else value

        task = asyncio.create_task(execute())
        task.add_done_callback(_consume)
        try:
            done, _ = await asyncio.wait({task}, timeout=plugin.get("timeoutMs", 100) / 1000)
            if not done or task.cancelled():
                raise ValueError("Plugin cancelled")
            finding = task.result()
            if finding is not None and (
                not isinstance(finding, dict) or set(finding) - {"action", "severity"}
                or finding.get("action") not in ("BLOCK", "AUDIT")
                or ("severity" in finding and finding["severity"] not in ("LOW", "MEDIUM", "HIGH"))
            ):
                raise ValueError("Invalid plugin finding")
            return finding
        finally:
            if not task.done():
                signal.set()
                task.cancel()

    async def _inspect_async(self, output: object) -> OutputGuardResult:
        started = time.perf_counter()
        result, hard = self._inspect(output)
        if not hard and isinstance(output, str):
            for plugin in self._policy["plugins"]:
                code = "PLUGIN_POLICY"
                try:
                    finding = await self._plugin(plugin, output)
                except Exception:
                    code = "PLUGIN_FAILURE"
                    finding = {"action": plugin.get("failMode", "BLOCK")}
                if finding is None:
                    continue
                if len(result["violations"]) < self._max_violations:
                    result["violations"].append({"code": code, "validator": plugin["name"],
                                                 "severity": finding.get("severity", "HIGH")})
                if finding["action"] == "BLOCK":
                    if self._mode == "SHADOW_AUDIT":
                        result["hypotheticalDecision"] = "BLOCK"
                    if self._mode != "SHADOW_AUDIT" or code == "PLUGIN_FAILURE":
                        result["decision"] = "BLOCK"
                        result["allowed"] = False
                        result["sanitizedOutput"] = ""
        result["latencyMs"] = (time.perf_counter() - started) * 1000
        return result

    async def check_async(self, output: object) -> OutputGuardResult:
        result = await self._inspect_async(output)
        self._audit(result, self._fingerprint(output))
        return result

    @staticmethod
    def _assert(result: OutputGuardResult) -> str:
        if not result["allowed"]:
            raise OutputGuardBlockedError(result)
        return result["sanitizedOutput"]

    def assert_safe(self, output: object) -> str:
        return self._assert(self.check(output))

    async def assert_safe_async(self, output: object) -> str:
        return self._assert(await self.check_async(output))

    def stream(self) -> StreamSession:
        return StreamSession(self, self._policy.get("streaming", "BUFFERED"), bool(self._policy["plugins"]))

    def wrap_stream(self, iterable: Iterable[StreamChunk]) -> Iterator[str]:
        if self._policy["plugins"]:
            raise OutputGuardConfigurationError("Use wrap_stream_async with plugins")
        session = self.stream()
        upstream = iter(iterable)
        exhausted = False
        try:
            for chunk in upstream:
                update = session.push(chunk)
                if update["output"]:
                    yield update["output"]
                enforce(update)
            exhausted = True
            update = session.flush()
            if update["output"]:
                yield update["output"]
            enforce(update)
        finally:
            if session.summary is None:
                session.abort()
            close = getattr(upstream, "close", None)
            if not exhausted and close is not None:
                # Preserve the primary exception from the provider or the guard.
                try:
                    close()
                except Exception:
                    pass

    async def wrap_stream_async(self, iterable: AsyncIterable[StreamChunk] | Iterable[StreamChunk]) -> AsyncIterator[str]:
        session = self.stream()
        upstream = aiter(iterable) if isinstance(iterable, AsyncIterable) else iter(iterable)
        exhausted = False
        try:
            while True:
                try:
                    chunk = await anext(upstream) if isinstance(upstream, AsyncIterator) else next(upstream)
                except (StopIteration, StopAsyncIteration):
                    exhausted = True
                    break
                update = session.push(chunk)
                if update["output"]:
                    yield update["output"]
                enforce(update)
            update = await session.flush_async()
            if update["output"]:
                yield update["output"]
            enforce(update)
        finally:
            if session.summary is None:
                session.abort()
            if not exhausted:
                close = getattr(upstream, "aclose", None) or getattr(upstream, "close", None)
                if close is not None:
                    try:
                        closed = close()
                        if inspect.isawaitable(closed):
                            await closed
                    except Exception:
                        pass


def create_output_guard(config: Mapping[str, Any] | None = None) -> OutputGuard:
    return OutputGuard(config)


def create_stream_guard(config: Mapping[str, Any] | None = None) -> StreamSession:
    return OutputGuard(config).stream()
