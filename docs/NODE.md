# Node.js API

Load `llm-output-guard-lite` via ESM `import` or CommonJS `require`. The package provides separate TypeScript declaration entry points for both module systems.

| API | Behavior |
| --- | --- |
| `createOutputGuard(config?)` | Creates an independent guard |
| `guard.check(output)` and `await guard.checkAsync(output)` | Return a structured decision and sanitized output |
| `guard.assertSafe(output)` and `await guard.assertSafeAsync(output)` | Return allowed output or throw `OutputGuardBlockedError` |
| `guard.repairJson(output)` | Runs the bounded JSON lexer and structural checks. The repaired string can contain sensitive data |
| `guard.stream()` and `createStreamGuard(config?)` | Create an independent session with `push`, async `flush`, and `abort` |
| `guard.wrapStream(iterable)` | Yields guarded text from a synchronous or asynchronous iterable |
| `guard.createTransformStream()` | Returns a Node Web Streams readable/writable pair |
| `wrapClient(client, config?)` | Wraps supported non-streaming provider text methods |

The [core contract](../shared/specification/core.md) defines policies, defaults, results, JSON repair and violation codes. The [streaming and adapter contract](../shared/specification/streaming.md) covers stream completion, plugin configuration and SDK response limits. The [example index](EXAMPLES.md) identifies verified usage examples.

Trusted plugins require async validation. Use `guard.checkAsync`, `guard.assertSafeAsync` or buffered streaming with plugins. Audit request IDs should be opaque. Fingerprinting is opt-in.

The distribution was tested on Node.js 18, 20, 22 and 24 on macOS x64. Versions 18 and 20 are legacy compatibility targets. [Node.js release status](https://nodejs.org/en/about/previous-releases)
