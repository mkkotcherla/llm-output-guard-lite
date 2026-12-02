# LLM Output Guard Lite

**Local output guardrails for Node.js and Python applications that use language models.** Check model-generated text and JSON before it reaches a customer, a renderer, or a downstream service. Apply policies to redact recognizable personal information and credentials, block prohibited external media references, or validate the shape of structured responses.

Both implementations run in your application process with **zero runtime dependencies, telemetry, or network requests during validation**. Use separate policy instances for different agents, tenants, or output destinations.

## Where it helps

| Workflow | What the guard does |
| --- | --- |
| Customer support or chat | Redact recognizable email addresses, US SSNs, Luhn-valid card numbers, configured phone literals, and supported credential patterns before display. |
| JSON consumed by application code | Extract one object or array, apply explicitly enabled syntax repairs, and check required fields, basic types, allowed values, and length limits after redaction. |
| Markdown or HTML returned to users | Inspect supported links, image references, and HTML media attributes. Apply host policies and check supported URL components for recognizable sensitive values. |
| Streaming response | Buffer until the full response passes, or emit completed records under the bounded incremental policy. |
| Existing policy rollout | Use shadow audit to measure hypothetical decisions, then enable redaction or blocking where appropriate. |

```text
Model or SDK → output guard → application, renderer, or JSON consumer
                    └──────→ audit callback with decision metadata
```

## Installation

**Release status:** version 0.1.0 is available as verified build artifacts. The public npm and PyPI packages are pending publication. Download **verified-packages** from a successful run of [Package verification](https://github.com/mkkotcherla/llm-output-guard-lite/actions/workflows/package.yml), extract the archive, and install the desired package locally.

```sh
# Node.js
npm install ./llm-output-guard-lite-0.1.0.tgz

# Python
python -m pip install ./llm_output_guard_lite-0.1.0-py3-none-any.whl
```

Node supports ESM, CommonJS, and TypeScript declarations. Compatibility checks cover Node 18, 20, 22, and 24, with 18 and 20 treated as legacy targets. Python supports 3.10 through 3.14 in the verified matrix and includes typing information. See the [release checks and checksums](docs/OG-01E.md).

## Quick start

### Node.js

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard();
const result = guard.check('Contact user@example.test for help.');

if (result.allowed) {
  console.log(result.sanitizedOutput); // Contact [REDACTED_EMAIL] for help.
}
```

In CommonJS, use `const { createOutputGuard } = require('llm-output-guard-lite')`. Use `guard.assertSafe(output)` when the application should handle a rejection as an `OutputGuardBlockedError`.

### Python

```python
from llm_output_guard_lite import create_output_guard

guard = create_output_guard()
result = guard.check("Contact user@example.test for help.")

if result["allowed"]:
    print(result["sanitizedOutput"])  # Contact [REDACTED_EMAIL] for help.
```

Use `guard.assert_safe(output)` when the application should handle a rejection as an `OutputGuardBlockedError`. Async applications can use `await guard.check_async(output)` or `await guard.assert_safe_async(output)`.

## Integration patterns

### Validate JSON before downstream processing

Use JSON mode when the response will become application data. This example allows unquoted keys and trailing commas and requires a string `email` field. The guard parses the response, redacts the email, and verifies the resulting fields before returning it.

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

const data = JSON.parse(guard.assertSafe('{email: "user@example.test",}'));
console.log(data.email); // [REDACTED_EMAIL]
```

```python
import json

from llm_output_guard_lite import create_output_guard

guard = create_output_guard({
    "json": {
        "unquotedKeys": True,
        "trailingCommas": True,
        "required": ["email"],
        "fields": {"email": {"type": "string", "maxLength": 64}},
    },
})

data = json.loads(guard.assert_safe('{email: "user@example.test",}'))
print(data["email"])  # [REDACTED_EMAIL]
```

Use `check` or `assertSafe` / `assert_safe` for policy enforcement. The standalone JSON repair helper can return sensitive data. See the [JSON policy and violation codes](shared/specification/core.md#json-mode).

### Wrap an OpenAI or Anthropic client

The examples below take an already configured SDK client. SDKs are optional dependencies of your application. Use the appropriate method for that client.

**Node.js**

```js
import { wrapClient } from 'llm-output-guard-lite';

const guardedOpenAI = wrapClient(openaiClient, { mode: 'BLOCK' });
const completion = await guardedOpenAI.chat.completions.create(openaiRequest);

const guardedAnthropic = wrapClient(anthropicClient);
const message = await guardedAnthropic.messages.create(anthropicRequest);
```

**Python**

```python
from llm_output_guard_lite import wrap_client

guarded_openai = wrap_client(openai_client, {"mode": "BLOCK"})
completion = guarded_openai.chat.completions.create(**openai_request)

guarded_anthropic = wrap_client(anthropic_client)
message = guarded_anthropic.messages.create(**anthropic_request)
```

With async Python SDK clients, await the same `create(...)` calls. The adapters inspect every supported OpenAI text choice and refusal field or Anthropic text block. Unsupported content, including tool calls and mixed media blocks, raises `OutputGuardUnsupportedResponseError`. Provider-native streams and structured formats should use the standalone guard at the application's text or JSON boundary. See the [adapter contract](shared/specification/streaming.md#provider-adapters) and [runnable Node mock](packages/node/examples/providers.mjs).

### Protect a text stream

Use the default **BUFFERED** strategy when no output should be emitted until the complete response passes. **INCREMENTAL** validates completed LF-terminated records and holds unresolved content. It limits pending records and possible HTML tails to 2,048 UTF-16 code units. Earlier emissions cannot be recalled.

```js
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard(); // BUFFERED
for await (const safeChunk of guard.wrapStream(['Contact user@', 'example.test'])) {
  process.stdout.write(safeChunk);
}
```

```python
from llm_output_guard_lite import create_output_guard

guard = create_output_guard()  # BUFFERED

async def guarded_chunks(source):
    async for safe_chunk in guard.wrap_stream_async(source):
        yield safe_chunk
```

Python also offers `wrap_stream` for synchronous sources. See [stream completion, limits, and cancellation](shared/specification/streaming.md#streaming-contract).

### Add the guard to an HTTP or agent workflow

| Integration | Example |
| --- | --- |
| Express | [Guard a JSON response in a Node endpoint](examples/frameworks/express.mjs) |
| Next.js App Router | [Protect a route on the Node runtime](examples/frameworks/next/app/api/guard/route.js) |
| FastAPI | [Guard a Python JSON endpoint](examples/frameworks/fastapi_example.py) |
| Multiple agents | [Configure independent policies and validate example outputs](examples/node/policies.mjs) |
| Existing input guard | [Compose an input validator, model call, and output guard](examples/node/combined.mjs) |
| Custom business rule | [Run a trusted full-response plugin](packages/node/examples/stream-and-plugin.mjs) |

## Policy rollout and operations

1. **Choose a policy per destination.** Set `maxBytes`, relevant URL hosts, and any JSON field constraints. Review the [configuration and violation reference](shared/specification/core.md#configuration) and the [illustrative industry policies](examples/industry-policies.json).
2. **Start with representative fixtures.** Record expected allow, redact, and block decisions for your application. In a controlled environment, `SHADOW_AUDIT` preserves original output and reports its hypothetical decision. Keep enforcement in place wherever raw output is unsuitable.
3. **Enforce before delivery.** Send or parse only `sanitizedOutput` after an allowed decision. Handle blocked output with a generic application response. Use buffered streaming when strict whole-response enforcement is required.
4. **Collect minimal audit metadata.** Record decision, violation code, latency, and an opaque request ID through the optional callback. Fingerprinting is disabled by default. HMAC fingerprints require an application-managed secret. Callbacks are best effort, so use application-level delivery controls where audit retention is required.
5. **Keep renderer and application controls in place.** Apply HTML restrictions and appropriate sanitization, Content Security Policy, access controls, and downstream data validation at their respective boundaries.

## Coverage and limitations

The guard uses deterministic heuristics for **text, JSON, and supported references embedded in text**. It can flag a Markdown image URL. It cannot inspect image pixels, transcribe audio, or analyze video. Mixed provider responses with unsupported blocks are rejected by the adapters.

The guard is one control in an application. It does not guarantee detection of all PII or secrets, full HTML sanitization, semantic accuracy, regulatory compliance, or safe behavior after a redirect. See [security boundaries and private reporting](SECURITY.md).

## Documentation and verification

| Reference | Contents |
| --- | --- |
| [Node API](docs/NODE.md) and [Python API](docs/PYTHON.md) | Public methods, exceptions, streaming and SDK behavior |
| [Shared specification](shared/specification/core.md) | Configurations, defaults, violation codes, core resource limits and JSON repair |
| [Streaming and adapter contract](shared/specification/streaming.md) | Streaming strategies, plugin timeout behavior and supported provider responses |
| [Runnable example index](docs/EXAMPLES.md) | Examples for both languages, frameworks, policies and SDKs |
| [Release verification](docs/OG-01E.md) and [GitHub Actions](https://github.com/mkkotcherla/llm-output-guard-lite/actions) | Runtime coverage, shared fixtures, package checks and benchmark methodology |
| [Contributing](CONTRIBUTING.md) and [Roadmap](ROADMAP.md) | Local development and upcoming scope |

MIT licensed. Maintained by [Kotcherla Murali Krishna](https://github.com/mkkotcherla).
