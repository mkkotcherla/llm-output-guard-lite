# LLM Output Guard Lite

Local, heuristic guardrails for Node.js text and JSON responses. The package has zero runtime dependencies and makes no network calls during validation.

```sh
npm install llm-output-guard-lite
```

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard();
const result = guard.check('Contact user@example.test');
if (result.allowed) console.log(result.sanitizedOutput);
```

CommonJS projects can use `const { createOutputGuard } = require('llm-output-guard-lite')`. TypeScript declarations are included for both module systems.

- `createOutputGuard(config?)` creates a guard with `check`, `assertSafe` and `repairJson`. Enable `json: {}` to inspect decoded JSON strings and apply configured field rules. `repairJson` alone performs structural processing and can return sensitive values.
- `createStreamGuard(config?)` creates a session with `push`, asynchronous `flush` and `abort`. The default buffered strategy emits only after a whole-response check. `guard.wrapStream` accepts sync and async text sources. `guard.createTransformStream` returns a pair for Node Web Streams.
- `wrapClient(client, config?)` guards supported non-streaming OpenAI Chat Completions and Anthropic Messages text. Unsupported content blocks and provider-specific formats raise `OutputGuardUnsupportedResponseError`.
- Use `checkAsync` and `assertSafeAsync` for trusted full-response plugins. The audit callback receives decision metadata with no matched output.

The incremental strategy uses line boundaries and a conservative limit for incomplete records and possible HTML tails. It can stop after emitting earlier safe records. Shadow-audit passthrough can expose protected content.

The guard operates on text and recognized references. It does not inspect image pixels, audio, video, or every renderer construct. Use renderer-level restrictions, context-appropriate sanitization, and Content Security Policy where applicable.

MIT licensed. See the included LICENSE.

Verified on Node.js 18, 20, 22 and 24. Node.js 18 and 20 are legacy compatibility targets. [Node.js release status](https://nodejs.org/en/about/previous-releases)
