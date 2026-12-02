# Node streaming and integrations

## Streaming contract

Call `guard.stream()` or `createStreamGuard(config?)` to create an independent session. `push(chunk)` returns an object with an `output` string and, if the session stopped, a `summary`. Await `flush()` for the same shape when the input ends. `abort()` returns the final summary and discards unprocessed input. The `summary` getter exposes the final summary when available.

The summary has the policy result fields except `sanitizedOutput`, plus `stream.status` (COMPLETED, BLOCKED or ABORTED), `inputBytes`, `emittedBytes` and `partialEmission`. Byte counts distinguish accepted decoded input from output produced by the session. `partialEmission` means the session produced output before a block or abort. Consumers may still have queued output, and previously delivered data cannot be recalled. Collect the `output` value from every update, including a final update with a BLOCKED summary, to see output already produced. Repeated flush returns the same summary with an empty string. Push after finalization starts throws `TypeError`. Aborting an already finalized session returns its existing summary.

Supply strings or UTF-8 `Uint8Array` chunks, including Node.js Buffers. Use one nonempty chunk type per session. Empty chunks do not change encoding state. Byte decoding is strict and maintains UTF-8 state across chunks. String chunks carry a trailing high surrogate until the next chunk or flush. Unpaired string surrogates follow Node UTF-8 byte-count semantics. Oversize or invalid chunks are rejected before processing their output. Cumulative input and output remain within `maxBytes`.

| Strategy | Emission contract |
| --- | --- |
| BUFFERED | Default. Checks the whole response at flush. A blocked response emits zero content. Supports complete JSON and full-response plugins |
| INCREMENTAL | Inspects complete LF-terminated records and the final incomplete record. The unresolved record is limited to 2048 UTF-16 code units including its delimiter. A record containing `<` enters a bounded tail buffer until flush, so HTML candidates spanning lines stay together. A record or tail exceeding the cap blocks |
| PASSTHROUGH_AUDIT | Emits decoded input as it arrives and inspects the size-bounded response on flush. Requires SHADOW_AUDIT. Protected content can reach consumers |

Incremental mode withholds unresolved text, including supported email, card, credential, URL and Markdown candidates within a record. The HTML tail rule also applies to benign text containing `<`. The strategy can delay single-line responses until flush and can block benign long lines. Use buffered mode for whole-response BLOCK, JSON, full-response plugins, rules that match a literal containing LF, or compatibility with longer records. Incremental mode uses REDACT, supports explicit rule-level blocks and can stop after earlier safe records have already been delivered. Renderer constructs outside the supported core subset require renderer-level controls.

`guard.wrapStream(iterable)` accepts sync and async iterable sources. It yields allowed output, raises `OutputGuardBlockedError` on a block and preserves upstream exceptions. Closing the wrapper closes an active upstream iterator. `guard.createTransformStream()` returns a Node Web Streams readable/writable pair for `pipeThrough()`. The pair implements backpressure and finalizes on writer abort or reader cancellation. For strict buffering, consume the readable alongside writes or use `pipeThrough()`.

The session generates one final summary. The optional best-effort audit callback applies the same concurrency limit as ordinary checks. Stream audit fingerprints are computed over accepted input and included only when the stream completes. Stable stream codes are STREAM_INPUT, STREAM_LIMIT and STREAM_ABORTED.

## Trusted plugins

Register an array of up to 16 plugins using `plugins`. Each plugin has an ASCII identifier `name`, optional integer `priority` (default 0), optional `timeoutMs` (default 100, range 1–5000), optional `failMode` (BLOCK by default or AUDIT) and `validate({ output, signal })`. Plugins see the original complete string. They run in ascending priority and registration order for ties. They may return `null` or a finding with action BLOCK or AUDIT and optional severity. Core sanitizers own text replacement.

Use `checkAsync`, `assertSafeAsync` or buffered streaming when plugins are configured. Synchronous `check` and `assertSafe` raise a configuration error for plugin-enabled guards. A finding uses PLUGIN_POLICY, and a rejection, timeout or invalid return uses PLUGIN_FAILURE, with the registered name as validator. Plugin exception messages are excluded. Shadow audit can report plugin policy blocks as hypothetical. Fail-closed plugin failures are enforced in shadow mode.

Plugins are trusted application code. Timeouts and stream cancellation signal cooperative abort. JavaScript timers cannot interrupt CPU-intensive synchronous work, and a plugin that ignores cancellation can continue its own work after the guard has returned.

## Provider adapters

`wrapClient(client, config?)` returns an explicit facade with supported `create` methods. The adapter awaits the provider with its original receiver and returns a guarded response as a standard Promise. SDK promise helper methods such as `withResponse()` are outside the facade. Ordinary response metadata and unknown non-content fields are copied through. The adapter guards the supported text surfaces, with aggregate byte budgets and at most 128 choices or content blocks.

- OpenAI Chat Completions checks every choice's string content and refusal field. Nonempty tool calls, arguments, function calls, audio, annotations, reasoning fields and log probabilities are unsupported. Responses API and provider-specific streaming events are outside the facade. [OpenAI Node 4.104.0 Chat Completions contract](https://github.com/openai/openai-node/blob/v4.104.0/src/resources/chat/completions/completions.ts)
- Anthropic Messages checks every plain text block and checks concatenated text when there are multiple blocks. If the necessary redaction cannot preserve block boundaries, the adapter rejects the response. Citation-bearing text blocks, tool calls, tool arguments, reasoning, multimodal or unknown content blocks, and provider streaming events are unsupported. [Anthropic TypeScript Messages contract](https://platform.claude.com/docs/en/api/typescript/messages/create)

Provider-specific structured response formats and streaming requests are rejected. Use standalone JSON checks and generic text streams for those integration points. Unsupported requests or response types throw `OutputGuardUnsupportedResponseError`. Policy blocks throw `OutputGuardBlockedError`. Provider exceptions propagate unchanged. Tool authorization and execution remain the application's responsibility.

The [stream fixtures](../test-vectors/stream.json) specify final decisions and concatenated output for the Python port.
