import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [tarball, ...requestedRuntimes] = process.argv.slice(2);
if (!tarball) throw new Error('Usage: node scripts/verify-tarball.mjs <tarball> [node executables...]');
const runtimes = requestedRuntimes.length ? requestedRuntimes.map(path => resolve(path)) : [process.execPath];
const cwd = mkdtempSync(join(tmpdir(), 'output-guard-consumer-'));
const env = { PATH: process.env.PATH, NO_COLOR: '1' };

function run(command, args) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', resolve(tarball), '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--userconfig=/dev/null', '--globalconfig=' + join(cwd, 'empty-npmrc'), '--cache=' + join(cwd, 'cache')]);
  run('npm', ['ls', '--all', '--omit=dev', '--offline', '--userconfig=/dev/null', '--globalconfig=' + join(cwd, 'empty-npmrc')]);

  for (const [ext, imports] of [
    ['mjs', "import assert from 'node:assert/strict';\nimport * as pkg from 'llm-output-guard-lite';"],
    ['cjs', "const assert = require('node:assert/strict');\nconst pkg = require('llm-output-guard-lite');"]
  ]) {
    writeFileSync(join(cwd, 'consumer.' + ext), `${imports}
async function main() {
  const guard = pkg.createOutputGuard();
  assert.equal(guard.assertSafe('Hi user@example.test'), 'Hi [REDACTED_EMAIL]');
  const stream = pkg.createStreamGuard({ mode: 'BLOCK' });
  assert.equal(stream.push('user@example.test').output, '');
  const final = await stream.flush();
  assert.equal(final.output, '');
  assert.equal(final.summary.decision, 'BLOCK');
  assert.equal(typeof pkg.wrapClient, 'function');
  assert.equal(typeof pkg.OutputGuardBlockedError, 'function');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
`);
  }
  for (const runtime of runtimes) {
    run(runtime, ['--version']);
    run(runtime, ['consumer.mjs']);
    run(runtime, ['consumer.cjs']);
  }

  writeFileSync(join(cwd, 'type-consumer.mts'), `
import { createOutputGuard, type OutputGuardResult } from 'llm-output-guard-lite';
const output: OutputGuardResult = createOutputGuard().check('fixture');
void output;
`);
  writeFileSync(join(cwd, 'type-consumer.cts'), `
import guard = require('llm-output-guard-lite');
const stream: guard.StreamUpdate = guard.createStreamGuard().push('fixture');
void stream;
`);
  run(process.execPath, [fileURLToPath(new URL('../node_modules/typescript/lib/tsc.js', import.meta.url)),
    '--noEmit', '--strict', '--types', 'node',
    '--typeRoots', fileURLToPath(new URL('../node_modules/@types', import.meta.url)),
    '--module', 'NodeNext', '--target', 'ES2022', 'type-consumer.mts', 'type-consumer.cts']);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
