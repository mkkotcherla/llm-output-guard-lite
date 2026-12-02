import asyncio
import hashlib
import hmac
import json
import random
from pathlib import Path

import pytest

from llm_output_guard_lite import (
    OutputGuardBlockedError, OutputGuardConfigurationError, create_output_guard, create_stream_guard,
)

VECTORS = Path(__file__).resolve().parents[3] / "shared" / "test-vectors"


def gather(chunks, config=None):
    session = create_stream_guard(config)
    out = []
    for chunk in chunks:
        result = session.push(chunk)
        out.append(result["output"])
        if "summary" in result:
            break
    result = session.flush()
    return "".join(out) + result["output"], result["summary"]


@pytest.mark.parametrize("vector", json.loads((VECTORS / "stream.json").read_text()), ids=lambda m: m["name"])
def test_stream_vector(vector):
    output, summary = gather(vector["chunks"], vector["config"])
    assert output == vector["output"]
    assert summary["decision"] == vector["decision"]
    assert summary.get("hypotheticalDecision") == vector.get("hypotheticalDecision")
    assert summary["stream"]["status"] == vector["status"]
    assert summary["stream"]["partialEmission"] == vector["partialEmission"]


def test_stream_boundaries():
    text = "Hello 👋\nContact user@example.test and 4111 1111 1111 1111\n" + "sk-" + "Synthetic" * 85
    expected = "Hello 👋\nContact [REDACTED_EMAIL] and [REDACTED_CARD]\n[REDACTED_SECRET]"
    splits = [[text[i:i + n] for i in range(0, len(text), n)] for n in (1, 3, 17)]
    splits += [[text[:i], text[i:]] for i in range(len(text) + 1)]
    rnd = random.Random(4711)
    cuts = sorted({0, len(text), *(rnd.randrange(len(text)) for _ in range(64))})
    splits.append([text[a:b] for a, b in zip(cuts, cuts[1:])])
    for chunks in splits:
        for strategy in ("BUFFERED", "INCREMENTAL"):
            out, summary = gather(chunks, {"streaming": strategy})
            assert out == expected
            assert summary["stream"]["inputBytes"] == len(text.encode())
            assert summary["stream"]["emittedBytes"] == len(expected.encode())


def test_utf8_and_bad_inputs():
    text = "\ufeffनमस्ते 👋 user@example.test\n"
    data = text.encode()
    for split in range(len(data) + 1):
        out, summary = gather([memoryview(data[:split]), bytearray(data[split:])], {"streaming": "INCREMENTAL"})
        assert out == "\ufeffनमस्ते 👋 [REDACTED_EMAIL]\n"
        assert summary["stream"]["inputBytes"] == len(data)
    for bad in ([b"\xf0"], [b"\xff"], ["a", b"a"], [b"a", "a"], [None]):
        out, summary = gather(bad)
        assert out == ""
        assert summary["violations"][0]["code"] == "STREAM_INPUT"
    out, summary = gather(["\ud83d", "\udc4b"])
    assert summary["stream"]["inputBytes"] == 4


def test_stream_limits_media_and_finalization():
    for bad in ("![unclosed", '<img src="https://example.test', "sk-" + "x" * 2100):
        out, summary = gather([bad], {"streaming": "INCREMENTAL"})
        assert out == ""
        assert summary["decision"] == "BLOCK"
    out, summary = gather(["12345", "67890"], {"maxBytes": 9})
    assert out == "" and summary["violations"][0]["code"] == "STREAM_LIMIT"
    out, summary = gather([b"12345", b"67890"], {"maxBytes": 9})
    assert out == "" and summary["violations"][0]["code"] == "STREAM_LIMIT"
    out, summary = gather(["abc\n<im", 'g\nsrc="https://example.test/x">'],
                          {"streaming": "INCREMENTAL", "rules": {"EXTERNAL_MEDIA": {"action": "REDACT"}}})
    assert out == "abc\n[BLOCKED_EXTERNAL_MEDIA]"
    out, summary = gather(["abc\n", "abc\n"], {"maxBytes": 24, "streaming": "INCREMENTAL", "sensitiveLiterals": ["abc"]})
    assert out == "[REDACTED_SECRET]\n"
    assert summary["violations"][-1]["code"] == "STREAM_LIMIT"

    session = create_stream_guard()
    session.push("Hello")
    final = session.flush()
    assert final["output"] == "Hello"
    assert session.flush() == {"output": "", "summary": final["summary"]}
    assert session.abort() == final["summary"]
    with pytest.raises(TypeError):
        session.push("more")


def test_passthrough_fingerprint_and_partial_output():
    events = []
    secret = "synthetic-audit-key"
    guard = create_output_guard({"mode": "SHADOW_AUDIT", "streaming": "PASSTHROUGH_AUDIT",
                                 "audit": {"callback": events.append, "fingerprintSecret": secret}})
    text = "Hello 👋 user@example.test"
    assert "".join(guard.wrap_stream(text)) == text
    assert events[0]["hypotheticalDecision"] == "REDACT"
    assert events[0]["fingerprint"] == hmac.new(secret.encode(), text.encode(), hashlib.sha256).hexdigest()
    assert "user@example.test" not in str(events[0])

    out, summary = gather(["12345", "67890"], {"mode": "SHADOW_AUDIT", "streaming": "PASSTHROUGH_AUDIT", "maxBytes": 9})
    assert out == "12345" and summary["stream"]["partialEmission"]


def test_stream_iterators_upstream_and_abort():
    events = []
    guard = create_output_guard({"streaming": "INCREMENTAL", "audit": {"callback": events.append}})
    error = RuntimeError("fixture upstream")
    closed = []

    def stream():
        try:
            yield "Safe\n"
            raise error
        finally:
            closed.append(True)

    latest = guard.wrap_stream(stream())
    assert next(latest) == "Safe\n"
    with pytest.raises(RuntimeError) as exc:
        next(latest)
    assert exc.value is error and closed == [True]
    latest = guard.wrap_stream(stream())
    assert next(latest) == "Safe\n"
    latest.close()
    assert closed == [True, True]
    assert len(events) == 2 and all(event["stream"]["status"] == "ABORTED" for event in events)
    with pytest.raises(OutputGuardBlockedError):
        list(create_output_guard().wrap_stream(["safe\n", "![unclosed"]))


def test_async_stream_iterators_and_abort_pending_validation():
    async def run():
        guard = create_output_guard({"streaming": "INCREMENTAL"})

        async def source():
            yield "hello\n"
            yield "user@"
            yield "example.test"

        assert "".join([part async for part in guard.wrap_stream_async(source())]) == "hello\n[REDACTED_EMAIL]"
        assert "".join([part async for part in guard.wrap_stream_async(["safe"] )]) == "safe"
        pending = asyncio.Event()
        cancelled = asyncio.Event()

        async def slow(ctx):
            pending.set()
            try:
                await asyncio.sleep(10)
            finally:
                assert ctx["signal"].is_set()
                cancelled.set()

        stream = create_stream_guard({"plugins": [{"name": "slow", "validate": slow, "timeoutMs": 5000}]})
        stream.push("test")
        with pytest.raises(OutputGuardConfigurationError):
            stream.flush()
        flush = asyncio.create_task(stream.flush_async())
        await pending.wait()
        assert stream.abort()["stream"]["status"] == "ABORTED"
        assert (await flush)["output"] == ""
        await asyncio.wait_for(cancelled.wait(), 1)
        fresh = create_stream_guard()
        fresh.push("hello")
        a, b = await asyncio.gather(fresh.flush_async(), fresh.flush_async())
        assert a["output"] == "hello" and b["output"] == ""
        assert a["summary"] == b["summary"]

    asyncio.run(run())


def test_external_task_cancel_and_async_upstream_errors():
    async def run():
        events = []
        guard = create_output_guard({"streaming": "INCREMENTAL", "audit": {"callback": events.append}})
        upstream_error = ValueError("fixture upstream error")
        closed = []

        async def upstream():
            try:
                yield "safe\n"
                raise upstream_error
            finally:
                closed.append(True)

        wrapped = guard.wrap_stream_async(upstream())
        assert await anext(wrapped) == "safe\n"
        with pytest.raises(ValueError) as raised:
            await anext(wrapped)
        assert raised.value is upstream_error
        assert closed and events[0]["stream"]["status"] == "ABORTED"

        began = asyncio.Event()
        ended = asyncio.Event()

        async def slow(ctx):
            began.set()
            try:
                await asyncio.sleep(10)
            finally:
                assert ctx["signal"].is_set()
                ended.set()

        session = create_stream_guard({"plugins": [{"name": "slow", "timeoutMs": 5000, "validate": slow}]})
        session.push("fixture")
        running = asyncio.create_task(session.flush_async())
        await began.wait()
        running.cancel()
        with pytest.raises(asyncio.CancelledError):
            await running
        assert session.summary["stream"]["status"] == "ABORTED"
        await asyncio.wait_for(ended.wait(), 1)

    asyncio.run(run())
