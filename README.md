# LLM Output Guard Lite

A local, heuristic guard for text and structured output from language models. The Node.js core has zero runtime dependencies and performs no network requests or telemetry.

This repository is at checkpoint OG-01E. The Node.js core, streaming, plugins, and text SDK adapters are available for local development in [packages/node](packages/node). The Python port is in [packages/python](packages/python) with synchronous and asynchronous validation, streaming, and text SDK adapters.

## Run locally

```sh
cd packages/node
npm ci
npm run typecheck
npm test
```

```js
import { createOutputGuard } from './dist/index.js';

const guard = createOutputGuard();
const result = guard.check('Contact user@example.test');
if (result.allowed) console.log(result.sanitizedOutput);
```

Run the [stream and plugin example](packages/node/examples/stream-and-plugin.mjs) or the [mock provider example](packages/node/examples/providers.mjs) with Node after building.

See the [streaming and adapter contract](shared/specification/streaming.md), [core contract](shared/specification/core.md), [security boundaries](SECURITY.md), and the [OG-01B verification report](docs/OG-01B.md).

The [OG-01C release candidate report](docs/OG-01C.md) records the verified local npm tarball, compatibility matrix and checksums.

See the [Python API](docs/PYTHON.md) and [OG-01D release candidate report](docs/OG-01D.md) for the verified wheel and source distribution.

See the [Node API](docs/NODE.md), [examples](docs/EXAMPLES.md), and [release readiness report](docs/OG-01E.md).

Author and maintainer: [Kotcherla Murali Krishna](https://github.com/mkkotcherla).
