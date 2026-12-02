# Contributing

Use synthetic fixtures for output, credentials, personal information, audit fingerprints and SDK responses.

## Node.js

Use Node.js 22 or 24 for development. Install from the lock file and run the source checks from `packages/node`.

```sh
npm ci --ignore-scripts
npm run lint
npm run typecheck
npm test
npm run coverage
```

The compatibility suite also exercises Node.js 18 and 20 using build output compiled with supported tooling.

## Python

Use a fresh venv from `packages/python`.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m mypy --python-version 3.10
python -m coverage run --branch --source=llm_output_guard_lite -m pytest
python -m coverage report
```

Run `python3 shared/verify-conformance.py` from the repository root after building Node. Update the shared contract and canonical fixtures when intentionally changing observable behavior. Check the [release procedure](docs/RELEASING.md) for package builds and artifact verification. Use the [security reporting procedure](SECURITY.md) for private disclosures.
