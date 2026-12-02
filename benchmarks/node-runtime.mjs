import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createOutputGuard } from '../packages/node/dist/index.js';

const entry = new URL('../packages/node/dist/index.js', import.meta.url).href;
const round = value => Number(value.toFixed(3));
function quantiles(values) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(p => round(values[Math.ceil(p * values.length) - 1]));
}
function fresh(source, args = []) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source, ...args], { encoding: 'utf8' });
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr);
  return JSON.parse(result.stdout);
}

console.log(process.version, process.platform, process.arch);
const importSamples = Array.from({ length: 25 }, () => fresh(`
  import { performance } from 'node:perf_hooks';
  const start = performance.now();
  await import(process.argv[1]);
  console.log(JSON.stringify(performance.now() - start));
`, [entry]));
console.log('cold import p50/p95/p99 ms', quantiles(importSamples));

const line = 'Synthetic line for user@example.test.\n';
for (const strategy of ['BUFFERED', 'INCREMENTAL', 'PASSTHROUGH_AUDIT']) {
  const outcome = fresh(`
    const { createOutputGuard } = await import(process.argv[1]);
    const strategy = process.argv[2];
    const line = process.argv[3];
    const max = 256 * 1024;
    const input = line.repeat(Math.ceil(max / line.length)).slice(0, max);
    const chunks = input.match(/[\\s\\S]{1,128}/g);
    const baseline = process.resourceUsage().maxRSS;
    const guard = createOutputGuard({ streaming: strategy, mode: strategy === 'PASSTHROUGH_AUDIT' ? 'SHADOW_AUDIT' : 'REDACT' });
    const session = guard.stream();
    for (const chunk of chunks) session.push(chunk);
    const final = await session.flush();
    if (!final.summary.allowed) throw new Error('Invalid benchmark fixture');
    const peak = process.resourceUsage().maxRSS;
    console.log(JSON.stringify({ peakKiB: peak, deltaFromFirstSampleKiB: peak - baseline }));
  `, [entry, strategy, line]);
  console.log(strategy, outcome);
}

const guard = createOutputGuard();
const text = ('Synthetic output containing user@example.test. ' + 'Ordinary sample text. '.repeat(200)).slice(0, 4096);
const count = 1000;
for (const width of [1, 16]) {
  const times = [];
  async function check() {
    const start = performance.now();
    const result = await guard.checkAsync(text);
    if (!result.allowed) throw new Error('Invalid benchmark fixture');
    times.push(performance.now() - start);
  }
  const started = performance.now();
  for (let i = 0; i < count; i += width) {
    await Promise.all(Array.from({ length: Math.min(width, count - i) }, check));
  }
  console.log('batch', width, 'responses/s', Math.round(count * 1000 / (performance.now() - started)),
    'p50/p95/p99 ms', quantiles(times));
}
