# OG-01C npm release candidate

The verified local artifact is `llm-output-guard-lite-0.1.0.tgz`. It contains seven entries, including the ESM and CommonJS bundles, their separate declarations, the package manifest, README and MIT license.

| Measure | Value |
| --- | --- |
| Compressed | 28,983 bytes |
| Unpacked | 101,010 bytes |
| SHA-256 | `b6fdc44ef8b113dff4a2eb028edc0bc5e1fd53ffab4b6b62c4d99886189f3c6b` |
| npm integrity | `sha512-IjvPeonwyYFp/smIyMPbfr8Lz7vaxh3B9BDeOjLBhkjru030umTCz6JtFWeXcjj+fpTX30UrZikJ71ahzJxHuQ==` |

The hashes were recomputed from the tarball and compared with the [npm pack metadata](../artifacts/npm-pack.json). The [SHA-256 manifest](../artifacts/SHA256SUMS) can be checked with `shasum -a 256 -c SHA256SUMS` from the artifact directory.

## Verified checks

| Runtime on macOS x64 | Test suite | Installed ESM and CommonJS |
| --- | ---: | --- |
| Node.js 18.20.8 | 68 passed | Passed |
| Node.js 20.19.4 | 68 passed | Passed |
| Node.js 22.18.0 | 68 passed | Passed |
| Node.js 24.14.0 | 68 passed | Passed |

Node.js 18 and 20 are end-of-life compatibility targets. Development and packaging were run on Node.js 22.18.0. [Node.js release schedule](https://nodejs.org/en/about/previous-releases)

ESLint, strict TypeScript, tsdown, strict publint and Are the Types Wrong? v0.18.5 passed. The installed consumer compiled both .mts and .cts files under strict NodeNext rules and loaded the module by package name without network access. Its dependency tree contained only the package itself. All 31 shared fixtures passed in Node. ESM bundle coverage was 98.70% lines and 94.05% branches. Runtime performance measurements are in the [core report](OG-01A.md) and [stream report](OG-01B.md).

## Reproduce the package checks

Run from `packages/node` with the locked development dependencies installed and a temporary output directory to preserve the verified candidate.

```sh
npm run lint
npm run typecheck
npm test
release_dir=$(mktemp -d)
npm pack --pack-destination "$release_dir"
tarball="$release_dir/llm-output-guard-lite-0.1.0.tgz"
npm run lint:package -- run "$tarball" --strict
npm run check:types:package -- "$tarball" --no-definitely-typed
npm run verify:tarball -- "$tarball"
```

The verification script accepts optional Node.js executable paths after the tarball path.

## Release status

The public npm endpoint returned package-not-found on 2 December 2026. Public installation and publisher identity verification remain pending publication approval. Browser, Edge, and operating systems other than macOS x64 were outside this compatibility run. Content coverage remains text, structured JSON and supported references in text. The Python package and cross-language tests are pending OG-01D. No package was published.
