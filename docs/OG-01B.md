# OG-01B verification

The Node implementation now includes buffered, incremental and passthrough-audit streams, trusted full-response plugins, and explicit SDK text adapters. The [integration contract](../shared/specification/streaming.md) defines the public API, limits, supported response surfaces and audit semantics.

| Check | Result |
| --- | --- |
| Strict TypeScript, tsdown and declaration consumer example | Passed |
| Node.js 20.19.4 | 68 of 68 tests passed |
| Node.js 22.18.0 | 68 of 68 tests passed |
| Node.js 18 and 24 | Compatibility unverified |
| Canonical test vectors | All 31 passed in Node. Python parity is pending |
| ESM bundle coverage | 98.70% lines, 94.05% branches, 97.39% functions |
| CommonJS | Smoke test passed |
| Provider adapters | OpenAI Node 4.104.0 and Anthropic SDK 0.54.0 passed with mock HTTP transports |
| Runnable examples | Stream and plugin, and mock provider examples passed. The provider TypeScript example type-checked |

Adversarial stream tests cover 1-, 3- and 17-code-unit chunks, all offsets of a representative fixture, deterministic randomized splits, UTF-8 byte boundaries, long credentials, incomplete media constructs, and cumulative limits. Tests assert concatenated output and zero content for buffered blocks. Iterator and Web Streams tests verify cancellation, upstream errors and plugin abort behavior. The library retains zero runtime dependencies. The two SDKs are development dependencies.

## Streaming performance

Node.js 22.18.0 on macOS x64, Intel Core i9-9880H at 2.30 GHz. The local benchmark uses synthetic email-bearing lines, 128-byte chunks, 15 warmups and 150 measured streams per strategy and size, reduced to 25 streams for the 256 KiB input. Throughput covers all pushes and flush. First-output latency starts before session creation and excludes network and upstream delivery. Run `node benchmarks/stream.mjs` from the project root after building.

| Input | Buffered MiB/s | Buffered first output p95 ms | Incremental MiB/s | Incremental first output p95 ms | Passthrough MiB/s | Passthrough first output p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 256 B | 5.54 | 0.050 | 2.04 | 0.061 | 8.00 | 0.004 |
| 1 KiB | 19.05 | 0.064 | 5.72 | 0.043 | 33.91 | 0.003 |
| 4 KiB | 45.41 | 0.120 | 7.67 | 0.030 | 51.99 | 0.002 |
| 16 KiB | 54.25 | 0.471 | 8.48 | 0.028 | 58.46 | 0.003 |
| 256 KiB | 57.02 | 5.448 | 8.47 | 0.059 | 55.15 | 0.018 |

Passthrough latency measures original, unchecked output. Incremental latency depends on line boundaries. Peak process memory, concurrent validation, cold imports and packed-consumer checks remain unmeasured here. Buffer limits apply to retained input. They do not represent the full JavaScript heap used by parsing or sanitizing.

## Limitations and release status

Incremental streaming uses LF boundaries and a conservative 2048-code-unit cap for unresolved input. A possible HTML start holds the remaining tail through flush. Whole-response policies and JSON repair require buffering. Provider-specific streaming events and structured response formats remain unsupported. The audit callback is best effort.

The ESM and CommonJS bundles are local build outputs. Release tarball size and integrity are pending OG-01C. The project remains local, and the Python implementation is scheduled for OG-01D. No open blocker remains for the tested OG-01B scope. The next checkpoint, OG-01C, requires approval.
