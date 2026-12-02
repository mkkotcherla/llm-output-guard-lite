from __future__ import annotations

import inspect
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, NoReturn, cast

from ._core import OutputGuard, create_output_guard
from ._inspect import utf8
from ._types import OutputGuardUnsupportedResponseError


def _unsupported() -> NoReturn:
    raise OutputGuardUnsupportedResponseError()


def _fields(value: Any) -> Mapping[str, Any]:
    if isinstance(value, dict):
        return cast(dict[str, Any], value)
    if callable(getattr(value, "model_copy", None)) and hasattr(value, "__dict__"):
        extras = getattr(value, "model_extra", None)
        return {**vars(value), **(extras if isinstance(extras, dict) else {})}
    return _unsupported()


def _copy(value: Any, updates: dict[str, Any]) -> Any:
    if isinstance(value, dict):
        return {**value, **updates}
    return value.model_copy(update=updates)


def _populated(value: Any) -> bool:
    return value is not None and (not isinstance(value, (list, tuple)) or bool(value))


def _list(value: Any) -> list[Any]:
    if not isinstance(value, list) or not 1 <= len(value) <= 128:
        _unsupported()
    return value


def _budget(texts: list[str], limit: int) -> None:
    total = 0
    for text in texts:
        if len(text) > limit:
            _unsupported()
        total += len(utf8(text))
        if total > limit:
            _unsupported()


@dataclass
class _Plan:
    values: list[str]
    rebuild: Callable[[list[str]], Any]
    check_combined: bool = False


def _plan_openai(response: Any) -> _Plan:
    choices = _list(_fields(response).get("choices"))
    messages = []
    values = []
    for choice in choices:
        fields = _fields(choice)
        message = fields.get("message")
        parts = _fields(message)
        others = ("audio", "tool_calls", "function_call", "annotations", "reasoning", "reasoning_content")
        if _populated(fields.get("logprobs")) or any(_populated(parts.get(key)) for key in others):
            _unsupported()
        keys = []
        for key in ("content", "refusal"):
            part = parts.get(key)
            if part is not None:
                if not isinstance(part, str):
                    _unsupported()
                values.append(part)
                keys.append(key)
        if not keys:
            _unsupported()
        messages.append((choice, message, keys))

    def rebuild(sanitized: list[str]) -> Any:
        checked = iter(sanitized)
        return _copy(response, {"choices": [
            _copy(choice, {"message": _copy(message, {key: next(checked) for key in keys})})
            for choice, message, keys in messages
        ]})

    return _Plan(values, rebuild)


def _plan_anthropic(response: Any) -> _Plan:
    blocks = _list(_fields(response).get("content"))
    values = []
    for block in blocks:
        parts = _fields(block)
        text = parts.get("text")
        if parts.get("type") != "text" or not isinstance(text, str) or _populated(parts.get("citations")):
            _unsupported()
        values.append(text)

    def rebuild(sanitized: list[str]) -> Any:
        return _copy(response, {"content": [_copy(block, {"text": text}) for block, text in zip(blocks, sanitized)]})

    return _Plan(values, rebuild, len(values) > 1)


class _TextMethod:
    def __init__(self, method: Callable[..., Any], guard: OutputGuard, provider: str):
        self._method = method
        self._guard = guard
        self._provider = provider

    def create(self, *args: Any, **kwargs: Any) -> Any:
        # The actual SDK has keyword-only parameters. Allow one positional mapping for mock clients.
        if len(args) > 1:
            _unsupported()
        body = {**(_fields(args[0]) if args else {}), **kwargs}
        stream = body.get("stream")
        if (stream is not None and stream is not False) or body.get("extra_body") is not None:
            _unsupported()
        if self._provider == "openai":
            format_ = body.get("response_format")
            modalities = body.get("modalities")
            if (format_ is not None and _fields(format_).get("type") != "text") or (
                modalities is not None and (not isinstance(modalities, (list, tuple)) or any(v != "text" for v in modalities))
            ) or body.get("logprobs") is True:
                _unsupported()
        else:
            output_config = body.get("output_config")
            if body.get("output_format") is not None or (output_config is not None and _fields(output_config).get("format") is not None):
                _unsupported()
        response = self._method(*args, **kwargs)
        if inspect.isawaitable(response):
            async def finish_async() -> Any:
                plan = self._plan(await response)
                checked = [await self._guard.assert_safe_async(value) for value in plan.values]
                _budget(checked, self._guard._max_bytes)
                if plan.check_combined and await self._guard.assert_safe_async("".join(plan.values)) != "".join(checked):
                    _unsupported()
                return plan.rebuild(checked)
            return finish_async()

        plan = self._plan(response)
        checked = [self._guard.assert_safe(value) for value in plan.values]
        _budget(checked, self._guard._max_bytes)
        if plan.check_combined and self._guard.assert_safe("".join(plan.values)) != "".join(checked):
            _unsupported()
        return plan.rebuild(checked)

    def _plan(self, response: Any) -> _Plan:
        plan = _plan_openai(response) if self._provider == "openai" else _plan_anthropic(response)
        _budget(plan.values, self._guard._max_bytes)
        return plan


@dataclass
class _Chat:
    completions: _TextMethod


class GuardedClient:
    def __init__(self, chat: _Chat | None, messages: _TextMethod | None):
        self._chat = chat
        self._messages = messages

    @property
    def chat(self) -> _Chat:
        if self._chat is None:
            _unsupported()
        return self._chat

    @property
    def messages(self) -> _TextMethod:
        if self._messages is None:
            _unsupported()
        return self._messages


def wrap_client(client: Any, config: Mapping[str, Any] | None = None) -> GuardedClient:
    guard = create_output_guard(config)
    chat_create = getattr(getattr(getattr(client, "chat", None), "completions", None), "create", None)
    messages_create = getattr(getattr(client, "messages", None), "create", None)
    if not callable(chat_create) and not callable(messages_create):
        _unsupported()
    return GuardedClient(
        _Chat(_TextMethod(chat_create, guard, "openai")) if callable(chat_create) else None,
        _TextMethod(messages_create, guard, "anthropic") if callable(messages_create) else None,
    )
