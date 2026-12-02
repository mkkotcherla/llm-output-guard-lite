"""Compare the Node and Python behavior for the shared fixtures."""

from pathlib import Path
import json
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/python/src"))

from llm_output_guard_lite import create_output_guard, create_stream_guard

NODE = """
import { readFileSync } from 'node:fs';
import { createOutputGuard, createStreamGuard } from './packages/node/dist/index.js';
const fixtures = kind => JSON.parse(readFileSync('shared/test-vectors/' + kind + '.json', 'utf8'));
const stable = ({ auditId, latencyMs, ...result }) => result;
const output = fixtures('core').map(v => stable(createOutputGuard(v.config).check(v.input)));
for (const v of fixtures('stream')) {
  const stream = createStreamGuard(v.config);
  let text = '';
  for (const chunk of v.chunks) {
    const update = stream.push(chunk);
    text += update.output;
    if (update.summary) break;
  }
  const final = await stream.flush();
  output.push({ output: text + final.output, summary: stable(final.summary) });
}
console.log(JSON.stringify(output));
"""


def stable(result):
    return {key: value for key, value in result.items() if key not in {"auditId", "latencyMs"}}


def vectors(kind):
    return json.loads((ROOT / "shared" / "test-vectors" / (kind + ".json")).read_text(encoding="utf-8"))


def main():
    results = [(v["name"], stable(create_output_guard(v.get("config")).check(v["input"]))) for v in vectors("core")]
    for v in vectors("stream"):
        stream = create_stream_guard(v["config"])
        parts = []
        for chunk in v["chunks"]:
            update = stream.push(chunk)
            parts.append(update["output"])
            if "summary" in update:
                break
        final = stream.flush()
        results.append((v["name"], {"output": "".join(parts) + final["output"], "summary": stable(final["summary"])}))
    node = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", NODE], cwd=ROOT))
    if len(results) != len(node):
        raise SystemExit("Different fixture counts")
    for (name, expected), actual in zip(results, node):
        if expected != actual:
            raise SystemExit(f"Cross-language behavior differs for fixture {name!r}")
    print(f"Compared {len(results)} fixtures across Node and Python")


if __name__ == "__main__":
    main()
