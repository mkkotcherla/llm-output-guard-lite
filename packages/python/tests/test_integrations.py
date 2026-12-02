import asyncio
import json
from types import SimpleNamespace

import pytest

from llm_output_guard_lite import (
    OutputGuardBlockedError, OutputGuardConfigurationError, OutputGuardUnsupportedResponseError,
    create_output_guard, wrap_client,
)


def test_plugin_order_timeouts_and_privacy():
    async def run():
        ordered = []
        events = []
        stopped = asyncio.Event()

        def plugin(name, priority, value, fail="BLOCK"):
            def validate(ctx):
                assert ctx["output"] == "whole response"
                ordered.append(name)
                return value
            return {"name": name, "priority": priority, "validate": validate, "failMode": fail}

        async def slow(ctx):
            ordered.append("timeout")
            try:
                await asyncio.sleep(10)
            finally:
                assert ctx["signal"].is_set()
                stopped.set()
                raise ValueError("test private plugin error")

        settings = {"audit": {"callback": events.append}, "mode": "SHADOW_AUDIT", "plugins": [
            plugin("invalid", 3, {"action": "REDACT"}, "AUDIT"),
            plugin("hypothetical", 0, {"action": "BLOCK", "severity": "MEDIUM"}),
            plugin("audit", 0, {"action": "AUDIT"}),
            {"name": "timeout", "validate": slow, "timeoutMs": 5},
        ]}
        guard = create_output_guard(settings)
        settings["plugins"].clear()
        with pytest.raises(OutputGuardConfigurationError):
            guard.check("whole response")
        result = await guard.check_async("whole response")
        await asyncio.wait_for(stopped.wait(), 1)
        assert ordered == ["hypothetical", "audit", "timeout", "invalid"]
        assert result["decision"] == result["hypotheticalDecision"] == "BLOCK"
        assert [v["code"] for v in result["violations"]] == [
            "PLUGIN_POLICY", "PLUGIN_POLICY", "PLUGIN_FAILURE", "PLUGIN_FAILURE",
        ]
        assert "test private plugin error" not in str(events)
        assert "whole response" not in str(events)
        hypothetical = create_output_guard({"mode": "SHADOW_AUDIT", "plugins": [
            plugin("hypothetical", 0, {"action": "BLOCK"})
        ]})
        result = await hypothetical.check_async("whole response")
        assert result["decision"] == "ALLOW"
        assert result["hypotheticalDecision"] == "BLOCK"
        strict = create_output_guard({"plugins": [plugin("strict", 0, {"action": "BLOCK"})]})
        with pytest.raises(OutputGuardBlockedError):
            await strict.assert_safe_async("whole response")
        assert (await strict.check_async(None))["violations"][0]["code"] == "INPUT_TYPE"

    asyncio.run(run())


def _openai_method(method):
    return wrap_client(SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=method)))).chat.completions


def _anthropic_method(method):
    return wrap_client(SimpleNamespace(messages=SimpleNamespace(create=method))).messages


def test_provider_mock_error_and_unsupported_shapes():
    with pytest.raises(OutputGuardUnsupportedResponseError):
        wrap_client(object())
    source = ValueError("provider exception fixture")

    class Fixture:
        def create(self, **kwargs):
            assert self is fixture
            if kwargs.get("error"):
                raise source
            return {"choices": [{"message": {"content": "safe"}}]}

    fixture = Fixture()
    chat = _openai_method(fixture.create)
    assert chat.create()["choices"][0]["message"]["content"] == "safe"
    with pytest.raises(ValueError) as matched:
        chat.create(error=True)
    assert matched.value is source
    for kwargs in ({"stream": True}, {"response_format": {"type": "json_schema"}}, {"logprobs": True},
                   {"modalities": ["audio"]}, {"extra_body": {"stream": True}}):
        with pytest.raises(OutputGuardUnsupportedResponseError):
            chat.create(**kwargs)
    for message in ({"tool_calls": [{"arguments": "test"}]}, {"reasoning_content": "test"},
                    {"content": [{"type": "text", "text": "test"}]}, {"content": None}, {"refusal": []}):
        with pytest.raises(OutputGuardUnsupportedResponseError):
            _openai_method(lambda: {"choices": [{"message": message}]}).create()
    with pytest.raises(OutputGuardUnsupportedResponseError):
        _openai_method(lambda: {"choices": []}).create()
    for blocks in ([{"type": "tool_use", "input": {}}], [{"type": "thinking", "thinking": "fixture"}],
                   [{"type": "text", "text": "safe", "citations": [{}]}],
                   [{"type": "text", "text": "user@"}, {"type": "text", "text": "example.test"}]):
        with pytest.raises(OutputGuardUnsupportedResponseError):
            _anthropic_method(lambda: {"content": blocks}).create()
    with pytest.raises(OutputGuardUnsupportedResponseError):
        _anthropic_method(lambda: {}).create(output_config={"format": {"type": "json_schema"}})


@pytest.mark.parametrize("async_mode", [False, True])
def test_pinned_openai_under_mock_transport(async_mode):
    httpx = pytest.importorskip("httpx")
    openai = pytest.importorskip("openai")
    response = {"id": "fixture", "object": "chat.completion", "model": "fixture", "created": 0,
                "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}, "choices": [
                    {"index": 0, "finish_reason": "stop", "logprobs": None,
                     "message": {"role": "assistant", "content": "Safe", "refusal": None}},
                    {"index": 1, "finish_reason": "stop", "logprobs": None,
                     "message": {"role": "assistant", "content": "user@example.test",
                                 "refusal": "Retry help@example.test"}},
                ]}
    requests = []

    def mock(request):
        assert request.url.path == "/chat/completions"
        requests.append(json.loads(request.content))
        return httpx.Response(200, json=response)

    transport = httpx.MockTransport(mock)
    kwargs = {"api_key": "fixture-only", "base_url": "https://mock.invalid"}
    body = {"model": "fixture", "messages": [{"role": "user", "content": "Fixture"}]}
    if async_mode:
        async def run():
            async with openai.AsyncOpenAI(**kwargs, http_client=httpx.AsyncClient(transport=transport)) as client:
                return await wrap_client(client).chat.completions.create(**body)
        result = asyncio.run(run())
    else:
        with openai.OpenAI(**kwargs, http_client=httpx.Client(transport=transport)) as client:
            result = wrap_client(client).chat.completions.create(**body)
    assert requests[0]["model"] == body["model"]
    assert result.usage.total_tokens == 3
    assert result.choices[0].message.content == "Safe"
    assert result.choices[1].message.content == "[REDACTED_EMAIL]"
    assert result.choices[1].message.refusal == "Retry [REDACTED_EMAIL]"
    assert response["choices"][1]["message"]["content"] == "user@example.test"


@pytest.mark.parametrize("async_mode", [False, True])
def test_pinned_anthropic_under_mock_transport(async_mode):
    httpx = pytest.importorskip("httpx")
    anthropic = pytest.importorskip("anthropic")
    response = {"id": "fixture", "type": "message", "model": "fixture", "role": "assistant",
                "stop_reason": "end_turn", "usage": {"input_tokens": 1, "output_tokens": 2}, "content": [
                    {"type": "text", "text": "Contact "},
                    {"type": "text", "text": "user@example.test", "citations": None},
                ]}

    def mock(request):
        assert request.url.path == "/v1/messages"
        assert json.loads(request.content)["max_tokens"] == 16
        return httpx.Response(200, json=response)

    transport = httpx.MockTransport(mock)
    kwargs = {"api_key": "fixture-only", "base_url": "https://mock.invalid"}
    body = {"model": "fixture", "max_tokens": 16, "messages": [{"role": "user", "content": "Fixture"}]}
    if async_mode:
        async def run():
            async with anthropic.AsyncAnthropic(**kwargs, http_client=httpx.AsyncClient(transport=transport)) as client:
                return await wrap_client(client).messages.create(**body)
        result = asyncio.run(run())
    else:
        with anthropic.Anthropic(**kwargs, http_client=httpx.Client(transport=transport)) as client:
            result = wrap_client(client).messages.create(**body)
    assert result.usage.output_tokens == 2
    assert result.content[0].text == "Contact "
    assert result.content[1].text == "[REDACTED_EMAIL]"
    assert response["content"][1]["text"] == "user@example.test"
