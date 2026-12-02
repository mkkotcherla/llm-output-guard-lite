# Python API

The distribution name is `llm-output-guard-lite` and the import name is `llm_output_guard_lite`. Python 3.10 or newer is required. Validation uses the standard library.

## Guard methods

| Method | Behavior |
| --- | --- |
| `create_output_guard(config=None)` | Make an independent guard |
| `check(output)`, `await check_async(output)` | Return a typed dictionary with the shared decision and violation schema |
| `assert_safe(output)`, `await assert_safe_async(output)` | Return allowed text or raise `OutputGuardBlockedError` |
| `repair_json(output)` | Return parse, repair and structural validation metadata for a string |
| `stream()`, `create_stream_guard(config=None)` | Make an independent session |
| `wrap_stream(iterable)` | Yield protected text from a synchronous iterable |
| `wrap_stream_async(iterable)` | Yield protected text from a synchronous or asynchronous iterable |

Policy and result keys use the shared camelCase schema. See the [policy and violation reference](../shared/specification/core.md). Calling the synchronous check or iterator wrapper with full-response plugins enabled raises `OutputGuardConfigurationError`. The raw output remains available to trusted validators. JSON repair alone can return sensitive data.

## Stream sessions

Push a string or UTF-8 bytes-like object with `push(chunk)`. Use one nonempty chunk type per session. `push` returns an update with an `output` string and an optional final `summary`. Finish with `flush()` or `await flush_async()`. The async method supports trusted plugins. `abort()` discards retained input, cancels an active async flush and returns a final summary. A session supports one producer and one active finalization. Read the shared [streaming contract](../shared/specification/streaming.md) for emission, byte counts and status.

Buffered mode emits after the complete response has passed validation. Incremental mode scans complete LF records and a bounded tail for possible HTML. Shadow passthrough emits original chunks before whole-response inspection. Earlier emissions cannot be recalled.

## Audit and plugins

An audit callback receives decision and violation metadata. Use a synchronous callback when running outside an asyncio event loop. A callback returning an awaitable requires a running loop. One audit callback can be in flight per guard. Additional callbacks are skipped while it is pending. Use an opaque request ID and enable HMAC fingerprints only when needed.

Plugins use the common names, priorities, timeouts and fail modes. The `validate` callable receives a dictionary with `output` and an `asyncio.Event` named `signal`. It can return a finding directly or via an awaitable. The signal is set on timeout or cancellation of an in-flight plugin. CPU-bound synchronous validators block the caller's event loop, and cooperative async cancellation does not isolate trusted plugin code.

## SDK integrations

`wrap_client(client, config=None)` exposes `chat.completions.create(**kwargs)` for OpenAI and `messages.create(**kwargs)` for Anthropic. Its return follows the provider's sync or awaitable behavior. The facade guards all supported choices or text blocks and preserves response model types and ordinary metadata. Known unsupported surfaces include tool calls and arguments, reasoning, unknown or multimodal content blocks, provider streaming formats, and provider-native structured response formats. Supported OpenAI refusal strings are checked. Raw and streaming SDK helper interfaces remain outside this facade. See the shared [provider contract](../shared/specification/streaming.md).

Runnable [sync JSON](../packages/python/examples/basic.py) and [async streaming](../packages/python/examples/async_stream.py) examples work after local installation. The [SDK test suite](../packages/python/tests/test_integrations.py) uses mock HTTP transports and synthetic data.

## Portability

Python uses a conservative standard-library URL and hostname policy. URL parsing and normalization can differ from Node's WHATWG URL implementation on uncommon inputs, including legacy IPv4 forms and unusual internationalized labels. The [conformance fixtures](../shared/test-vectors) define the verified overlap. Neither implementation inspects image pixels, audio or video.
