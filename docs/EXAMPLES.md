# Examples

All runnable examples use synthetic data. Frameworks and SDKs are optional example or development dependencies.

| Example | Coverage |
| --- | --- |
| [ESM policy examples](../examples/node/policies.mjs) | PII and credential redaction, blocked external media, host allowlists, extracted and repaired JSON, structural checks, buffered and incremental streams, shadow audit, custom policies, trusted plugins, independent agent policies |
| [CommonJS](../examples/node/basic.cjs) | Imports the packed module by its npm name |
| [TypeScript SDK usage](../packages/node/examples/providers.mts) | Type-checked OpenAI and Anthropic text methods |
| [Python sync](../packages/python/examples/basic.py) | Repairs and validates a JSON object |
| [Python async](../packages/python/examples/async_stream.py) | Protects an async text stream |
| [OpenAI and Anthropic Node mocks](../packages/node/examples/providers.mjs) | Runs both adapters without provider calls |
| [Python SDK tests](../packages/python/tests/test_integrations.py) | Verifies synchronous and asynchronous SDK clients under mock transports |
| [Express](../examples/frameworks/express.mjs) | Guards a JSON endpoint |
| [Next.js App Router](../examples/frameworks/next/app/api/guard/route.js) | Guards a route using the Node runtime |
| [FastAPI](../examples/frameworks/fastapi_example.py) | Guards a Python JSON endpoint |
| [Combined input and output guards](../examples/node/combined.mjs) | Composes a caller-supplied input guard, a mock model and the output guard |

Install the local npm tarball or wheel in a scratch consumer to run examples that import by package name. The Node provider examples under `packages/node/examples` use the local development build.

The [industry starter policies](../examples/industry-policies.json) cover customer support, finance, healthcare, education and software development. Both packages accept their settings. Replace the synthetic identifiers and hosts with your application values and validate them against representative responses. The policies are illustrative and carry no compliance certification.

Framework examples check generated text at the application boundary. Apply the application’s own request limits, authentication and renderer controls.

Express 5.3.0 and Next.js 16.4.6 were exercised against the npm tarball in a scratch project. The Next.js example passed a production build and POST route tests for redaction, blocking and malformed JSON. FastAPI 0.115.12 was exercised with the Python wheel and Starlette TestClient.
