import { performance } from 'node:perf_hooks';
import { createOutputGuard } from '../packages/node/dist/index.js';

const guard = createOutputGuard();
const json = createOutputGuard({ json: { unquotedKeys: true, trailingCommas: true } });
function sample(name, iterations, run) {
  for (let i = 0; i < 25; i++) run();
  const times = Array.from({ length: iterations }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  const quantile = p => times[Math.ceil(p * times.length) - 1].toFixed(3);
  console.log(name, quantile(0.5), quantile(0.95), quantile(0.99));
}
console.log(process.version, process.platform, process.arch, 'milliseconds (p50 p95 p99)');
for (const size of [256, 1024, 4096, 16384, 262144]) {
  const prefix = 'Synthetic response with user@example.test. ';
  const text = prefix + 'Ordinary sample text. '.repeat(Math.ceil(size / 22)).slice(0, size - prefix.length);
  if (Buffer.byteLength(text) !== size) throw new Error('Incorrect benchmark size');
  sample(String(size), size === 262144 ? 100 : 500, () => guard.check(text));
}
sample('guard creation', 500, () => createOutputGuard());
sample('JSON repair', 500, () => json.repairJson('{name: "synthetic fixture", active: true,}'));
