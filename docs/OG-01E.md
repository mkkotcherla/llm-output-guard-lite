# OG-01E release readiness

The local source tree, CI definitions, examples and all three version 0.1.0 artifacts are ready for review. The candidates remain unpublished.

| Artifact | Compressed size | SHA-256 |
| --- | ---: | --- |
| `llm-output-guard-lite-0.1.0.tgz` | 28,983 bytes | `b6fdc44ef8b113dff4a2eb028edc0bc5e1fd53ffab4b6b62c4d99886189f3c6b` |
| `llm_output_guard_lite-0.1.0-py3-none-any.whl` | 22,417 bytes | `2f229c0e010bc4ec878d4be4c98f45a6fa5eb11fa3759b9f08e9249d1136edf8` |
| `llm_output_guard_lite-0.1.0.tar.gz` | 17,912 bytes | `1110178f5782cf35e9516b30de9cfa99b461c97a5af27f84d74029ee3472aef7` |

All candidates match the [checksum manifest](../artifacts/SHA256SUMS). Clean builds in separate temporary source trees reproduced all three candidates byte for byte with the same local tooling. The npm unpacked size is 101,010 bytes and the [npm pack record](../artifacts/npm-pack.json) contains its SHA-512 integrity string. The package name was package-not-found on both public registries on 2 December 2026, indicating preliminary availability.

## Verification

| Check | Outcome |
| --- | --- |
| Node runtime matrix | 68 tests each on Node.js 18, 20, 22 and 24 on macOS x64 |
| Python runtime matrix | 91 tests each on CPython 3.10 through 3.14 on macOS x64 |
| Shared conformance | 31 fixtures matched in output, decisions, violation metadata and stream summaries, excluding IDs and timings |
| Core coverage | Node ESM 98.70% lines and 94.05% branches. Python 96.90% lines and 92.32% branches |
| npm candidate | Strict publint, Are the Types Wrong?, offline ESM and CommonJS loads by package name, and strict TypeScript consumers |
| Python candidates | Strict Twine checks and isolated offline installs of both files across the five tested Python versions |
| Runtime dependencies | Zero for both packages |
| SDKs | Pinned Node and Python OpenAI and Anthropic SDKs with mock transports |
| Integration examples | Express 5.3.0 and Next.js 16.4.6 production route passed loopback HTTP tests. FastAPI 0.115.12 passed TestClient tests |
| Workflow definitions | Four workflows passed local actionlint 1.7.12. Hosted GitHub Actions runs are pending |
| Reports and docs | API, configuration, violations, security limitations, contribution guide, changelog, roadmap, release gates and a runnable example index are included |

The [Node API](NODE.md), [Python API](PYTHON.md) and [shared core specification](../shared/specification/core.md) define the release contract. The [examples](EXAMPLES.md) include independent agent policies, input/output guard composition and illustrative industry settings. The GitHub directory contains issue templates, a pull request template and workflows for the runtime matrices, conformance and package verification. The workflows use pinned action revisions and read-only repository permissions. Package CI uploads build artifacts for review and performs no registry publication.

## Benchmarks

Representative 4 KiB response validation measured **0.031 ms p95 on Node.js** and **1.025 ms p95 on Python** on the local macOS x64 Intel Core i9 system. See the [Node core](OG-01A.md), [Node streaming](OG-01B.md), and [Python](OG-01D.md) reports for sizes, distributions and methodology.

The supplemental Node runtime benchmark ran on Node.js 22.18.0. Twenty-five independent processes measured dynamic import after process startup. The cold-import p50, p95 and p99 were 8.514, 9.031 and 9.032 ms. For 1,000 checks on 4 KiB inputs, one-at-a-time scheduling measured 26,238 responses/s and 0.050 ms p95. Batches of 16 promises measured 38,664 responses/s and 0.472 ms p95. Both schedules run the synchronous core on one JavaScript thread.

For a single 256 KiB stream in a fresh process per strategy, peak process RSS was 39,592 KiB for buffered, 48,652 KiB for incremental, and 40,004 KiB for shadow passthrough. RSS includes Node, the allocator and transient processing. The script samples the high-water mark after fixture preparation and after stream completion. Run `node benchmarks/node-runtime.mjs` after building.

## Remaining gates and limitations

Local implementation verification is complete. The GitHub owner and repository are pending approval. Hosted CI, public repository creation and push, authenticated publisher verification, publication, and public installations are later steps. Follow the [release procedure](RELEASING.md) and approve npm and PyPI publication separately.

The packages cover heuristic text and structured JSON protection. They recognize supported references in text and reject unsupported mixed provider blocks. They do not inspect media payloads, guarantee semantic correctness, or replace renderer security. Node and Python can differ on uncommon URL syntax outside the verified fixtures. Legacy Node.js 18 and 20 compatibility was verified locally. Browser, Edge and hosted runner compatibility remain unverified.
