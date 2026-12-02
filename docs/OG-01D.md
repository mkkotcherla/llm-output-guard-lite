# OG-01D Python release candidate

The Python port implements the shared text and structured JSON policies, asynchronous plugins, buffered and incremental streaming, shadow auditing, and OpenAI and Anthropic text adapters. It requires Python 3.10+ and has zero runtime and mandatory dependency metadata. The [Python API](PYTHON.md) documents its entry points and differences from Node.

| Artifact | Size | SHA-256 |
| --- | ---: | --- |
| `llm_output_guard_lite-0.1.0-py3-none-any.whl` | 22,417 bytes | `2f229c0e010bc4ec878d4be4c98f45a6fa5eb11fa3759b9f08e9249d1136edf8` |
| `llm_output_guard_lite-0.1.0.tar.gz` | 17,912 bytes | `1110178f5782cf35e9516b30de9cfa99b461c97a5af27f84d74029ee3472aef7` |

Both files passed `twine check --strict`. The wheel was built by Hatchling from the sdist and includes `py.typed`, metadata and the MIT license. The checksum manifest is in [artifacts](../artifacts/SHA256SUMS).

## Verification

| CPython on macOS x64 | Tests | Offline wheel install | Offline sdist build and install |
| --- | ---: | --- | --- |
| 3.10.20 | 91 passed | Passed | Passed |
| 3.11.15 | 91 passed | Passed | Passed |
| 3.12.8 | 91 passed | Passed | Passed |
| 3.13.13 | 91 passed | Passed | Passed |
| 3.14.4 | 91 passed | Passed | Passed |

Strict mypy using the Python 3.10 language target passed. Coverage on CPython 3.12.8 was **96.90% lines** and **92.32% branches**. The test suite includes official OpenAI Python 1.86.0 and Anthropic Python 0.54.0 SDKs with mock synchronous and asynchronous HTTP transports and synthetic data. The [artifact verifier](../packages/python/scripts/verify-artifact.py) uses uv to install in a fresh venv and checks metadata, dependency integrity and public entry points. The local build dependency wheelhouse also contained the Python 3.10 `tomli` backport. uv avoids relying on pip bootstrapping in standalone Python installations.

The [conformance comparison](../shared/verify-conformance.py) matched **all 31 fixtures** across both languages. It compared emitted text, policy decisions, violation metadata, and streaming status and byte counts after dropping audit IDs and timings. Run it after the Node build with `python3 shared/verify-conformance.py`.

## Python performance

CPython 3.12.8 on macOS x64, Intel Core i9-9880H at 2.30 GHz. The benchmark used synthetic prose with one test email for validation. It ran 300 checks per size, except for 40 checks at the 256 KiB limit, after 15 warmups. Use `PYTHONPATH=packages/python/src python3 benchmarks/python.py` from the project root to repeat the run.

| Check | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| 256 B | 0.070 | 0.087 | 0.164 |
| 1 KiB | 0.168 | 0.247 | 0.304 |
| 4 KiB | 0.598 | 1.025 | 1.260 |
| 16 KiB | 2.346 | 2.835 | 3.401 |
| 256 KiB | 37.219 | 38.328 | 38.553 |
| Guard creation | 0.004 | 0.004 | 0.022 |
| JSON repair | 0.032 | 0.034 | 0.081 |
| Import in fresh interpreter | 87.648 | 91.589 | 91.589 |

Streaming used 128-byte chunks, synthetic email-bearing lines and 75 iterations per size and strategy, reduced to 12 iterations at the limit. Latency excludes upstream delivery. Passthrough time measures delivery before inspection.

| Input | Strategy | Throughput MiB/s | First output p95 ms | Peak traced allocation at limit |
| --- | --- | ---: | ---: | ---: |
| 4 KiB | Buffered | 3.41 | 1.356 | — |
| 4 KiB | Incremental | 0.99 | 0.186 | — |
| 4 KiB | Passthrough audit | 3.33 | 0.026 | — |
| 256 KiB | Buffered | 3.56 | 74.440 | 2,394,119 B |
| 256 KiB | Incremental | 0.98 | 0.120 | 122,753 B |
| 256 KiB | Passthrough audit | 3.51 | 0.028 | 2,394,151 B |

Peak allocation was measured separately with `tracemalloc` after pre-creating chunks. It describes Python-traced memory, excluding interpreter and process overhead. For 500 representative 4 KiB validations with a shared guard, one worker processed 1,588 responses/s at 0.728 ms p95 and four workers processed 1,521 responses/s at 3.435 ms p95. These are local measurements.

## Limitations and release status

Python hostname parsing uses a conservative standard-library policy. Some inputs outside the shared fixtures can produce different results from Node's WHATWG URL parser. The integrations cover the documented text surfaces. Provider streaming events, structured response formats, and image, audio and video content remain outside the supported adapter contract.

The PyPI endpoint returned package-not-found on 2 December 2026. Both candidates remain local and unpublished. Publisher identity, public installation, CI and release readiness remain pending later gates. The next checkpoint, OG-01E, requires approval.
