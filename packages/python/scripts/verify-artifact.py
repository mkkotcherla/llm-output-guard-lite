"""Install one distribution in a fresh venv and exercise its public entry points."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

SMOKE = """
import asyncio
import sys
from importlib.metadata import distribution
from llm_output_guard_lite import create_output_guard, create_stream_guard

info = distribution('llm-output-guard-lite')
assert info.version == sys.argv[1]
assert not info.requires
assert any(str(file).endswith('/py.typed') for file in info.files or [])

guard = create_output_guard()
assert guard.assert_safe('Contact user@example.test') == 'Contact [REDACTED_EMAIL]'
assert list(guard.wrap_stream(['user@', 'example.test'])) == ['[REDACTED_EMAIL]']
session = create_stream_guard({'mode': 'BLOCK'})
assert session.push('user@example.test')['output'] == ''
assert session.flush()['summary']['decision'] == 'BLOCK'

async def verify():
    assert await guard.assert_safe_async('safe') == 'safe'
    assert [part async for part in guard.wrap_stream_async(['user@', 'example.test'])] == ['[REDACTED_EMAIL]']

asyncio.run(verify())
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--wheelhouse", type=Path, help="Offline build dependencies for an sdist install")
    args = parser.parse_args()
    artifact = args.artifact.resolve(strict=True)
    name = artifact.name
    if not name.startswith("llm_output_guard_lite-") or not name.endswith((".whl", ".tar.gz")):
        parser.error("expected a wheel or source distribution for llm-output-guard-lite")
    suffix = name.removeprefix("llm_output_guard_lite-")
    version = suffix.split("-", 1)[0] if name.endswith(".whl") else suffix.removesuffix(".tar.gz")
    uv = shutil.which("uv")
    if not uv:
        parser.error("uv is required for offline artifact verification")
    env = {"PATH": os.defpath}
    offline = [uv, "--no-config", "--offline", "--no-cache"]
    installer = [*offline, "pip"]
    with tempfile.TemporaryDirectory(prefix="output-guard-consumer-") as temp:
        location = Path(temp)
        subprocess.run([*offline, "venv", "--python", sys.executable, str(location / "venv")],
                       cwd=location, env=env, check=True)
        python = location / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        install = [*installer, "install", "--python", str(python), "--no-index", "--no-deps"]
        if args.wheelhouse:
            install.extend(("--find-links", str(args.wheelhouse.resolve(strict=True))))
        subprocess.run([*install, str(artifact)], cwd=location, env=env, check=True)
        subprocess.run([str(python), "-Ic", SMOKE, version], cwd=location, env=env, check=True)
        subprocess.run([*installer, "check", "--python", str(python)], cwd=location, env=env, check=True)


if __name__ == "__main__":
    main()
