# OG-01A verification

The npm and PyPI public endpoints returned HTTP 404 and package-not-found bodies for `llm-output-guard-lite` on 2 December 2026. These responses indicate preliminary availability. A public exact-name search found no obvious project match.

## Build and tests

| Check | Result |
| --- | --- |
| Strict TypeScript | Passed |
| tsdown | ESM, CommonJS and corresponding declarations built |
| Node.js 20.19.4 | 44 of 44 tests passed |
| Node.js 22.18.0 | 44 of 44 tests passed |
| Node.js 18 and 24 | Unverified |
| Shared fixtures | 26 of 26 passed in Node.js. Python conformance is pending OG-01D |
| ESM core coverage | 95.92% lines, 90.28% branches, 97.92% functions |
| CommonJS | Local smoke test. Full tests exercise the ESM core |

## Local performance

Node.js 22.18.0, macOS x64, Intel Core i9-9880H at 2.30 GHz. Each timed sample ran sequentially in one process after 25 warmups. The benchmark used 500 samples per size, except for the 256 KiB case with 100 samples. Text fixtures contain one synthetic email and ordinary prose. Run `node benchmarks/core.mjs` from the project root after building.

| Sample | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| 256 B | 0.012 | 0.018 | 0.032 |
| 1 KiB | 0.014 | 0.018 | 0.097 |
| 4 KiB | 0.023 | 0.031 | 0.090 |
| 16 KiB | 0.057 | 0.094 | 0.210 |
| 256 KiB | 0.942 | 1.287 | 1.372 |
| Guard creation | 0.003 | 0.004 | 0.023 |
| JSON repair | 0.010 | 0.031 | 0.063 |

These figures describe a local synthetic run. Cold imports, concurrency, memory and streaming benchmarks remain for later checkpoints. The local JavaScript bundles measure 22,768 bytes (ESM) and 23,934 bytes (CommonJS) before compression. Release package size, packed-consumer installation, Python compatibility, and cross-language parity remain unverified.

## Release status

Local core only. The Python package and GitHub workflow directories are scaffolds. Streaming, trusted plugins and SDK adapters remain for OG-01B. No public repository, release or package has been created. OG-01B requires checkpoint approval.
