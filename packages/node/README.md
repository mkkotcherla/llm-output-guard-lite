# llm-output-guard-lite

**llm-output-guard-lite is a local output guard for Node.js applications that use language models.** Use it after the model generates a response and before your app displays it, sends it to a customer, or passes it to another service. It checks text and structured JSON against configurable policies with zero runtime dependencies and no network calls during validation.

For example, a support chatbot might include a customer's email address in a response destined for a shared chat. The guard can replace the address with `[REDACTED_EMAIL]` before the message is sent. The same application can block a generated external image reference or reject a JSON response that is missing a required field.

```text
Model response → output guard → customer, renderer, or downstream service
```

## What it does

- **Redacts recognizable personal information and credentials.** Detect supported email, US SSN, payment card, and token patterns. Add application-specific sensitive literals and exact phone values.
- **Checks links and external media references.** Apply URL schemes and hostname policies to supported Markdown and HTML constructs. External media blocks by default unless you allow the host or change the policy. The guard never fetches the URL.
- **Validates structured JSON.** Extract one object or array, apply explicitly enabled repairs, and check required fields, basic types, allowed values, and length limits after redaction.
- **Protects text streams.** Buffered mode checks the complete response before emitting text. Incremental mode checks completed records within documented limits.
- **Supports policy rollout and auditing.** Choose redaction, blocking, or shadow audit. An optional callback receives decisions and violation codes without matched output. Trusted plugins can add application-specific rules.

## Installation

```sh
npm install llm-output-guard-lite
```

Node.js 18 or newer. ESM, CommonJS, and TypeScript declarations are included. Node.js 18 and 20 are legacy compatibility targets. A [Python package](https://pypi.org/project/llm-output-guard-lite/) offers an equivalent core API.

## Quick start

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard();
const result = guard.check('Contact user@example.test for help.');

if (result.allowed) {
  console.log(result.sanitizedOutput);
  // Contact [REDACTED_EMAIL] for help.
} else {
  console.log('Response blocked by output policy.');
}
```

CommonJS can use `const { createOutputGuard } = require('llm-output-guard-lite')`. The result reports `ALLOW`, `REDACT`, or `BLOCK`. Send only `sanitizedOutput` after an allowed decision. To handle a rejection as an error, use `guard.assertSafe(output)` and catch `OutputGuardBlockedError`.

## Validate model-generated JSON

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard({
  json: {
    unquotedKeys: true,
    trailingCommas: true,
    required: ['email'],
    fields: { email: { type: 'string', maxLength: 64 } },
  },
});

const record = JSON.parse(guard.assertSafe('{email: "user@example.test",}'));
console.log(record.email); // [REDACTED_EMAIL]
```

Use JSON mode on `check` or `assertSafe` for enforcement. The standalone `repairJson` helper can return sensitive values.

## Guard a text stream

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard(); // Buffered by default.
for await (const chunk of guard.wrapStream(['Contact user@', 'example.test'])) {
  process.stdout.write(chunk); // Contact [REDACTED_EMAIL]
}
```

Use buffered mode for strict whole-response enforcement. Incremental mode holds incomplete records and possible HTML tails within a 2,048-code-unit limit. A later violation can stop the stream after earlier records have been delivered. Shadow audit can expose original text and should be used where that exposure is acceptable.

## Connect to a model SDK or application framework

`wrapClient(client, config?)` wraps supported non-streaming OpenAI Chat Completions and Anthropic Messages text responses. The adapter checks supported choices and text blocks and rejects unsupported payloads such as mixed media or tool calls. For provider-native streaming or structured formats, apply the standalone guard at your application's text or JSON boundary.

- [OpenAI and Anthropic mock integration](https://github.com/mkkotcherla/llm-output-guard-lite/blob/main/packages/node/examples/providers.mjs)
- [Express, Next.js, FastAPI, and policy examples](https://github.com/mkkotcherla/llm-output-guard-lite/blob/main/docs/EXAMPLES.md)
- [Node API, policy settings, and stream contracts](https://github.com/mkkotcherla/llm-output-guard-lite/blob/main/docs/NODE.md)
- [Security boundaries and reporting](https://github.com/mkkotcherla/llm-output-guard-lite/blob/main/SECURITY.md)

## Scope

Detection is heuristic. The guard can inspect a supported image reference in text. It cannot inspect image pixels, audio, or video, authorize tool calls, or guarantee complete detection of sensitive data. Keep renderer sanitization, access controls, and application validation in place.

MIT licensed.
