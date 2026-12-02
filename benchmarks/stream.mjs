import { performance } from 'node:perf_hooks';
import { createOutputGuard } from '../packages/node/dist/index.js';

console.log(process.version, process.platform, process.arch);
console.log('strategy,bytes,MiB/s,first output p50 ms,first output p95 ms');
for (const size of [256, 1024, 4096, 16384, 262144]) {
  const line = 'Synthetic line for user@example.test.\n';
  const text = line.repeat(Math.ceil(size / line.length)).slice(0, size);
  const chunks = text.match(/[\s\S]{1,128}/g);
  for (const streaming of ['BUFFERED', 'INCREMENTAL', 'PASSTHROUGH_AUDIT']) {
    const guard = createOutputGuard({ streaming, mode: streaming === 'PASSTHROUGH_AUDIT' ? 'SHADOW_AUDIT' : 'REDACT' });
    const iterations = size === 262144 ? 25 : 150;
    const first = [];
    let elapsedMs = 0;
    async function run() {
      const start = performance.now();
      const session = guard.stream();
      let firstOutput;
      for (const chunk of chunks) {
        if (session.push(chunk).output && firstOutput === undefined) firstOutput = performance.now() - start;
      }
      const final = await session.flush();
      if (!final.summary.allowed || !(final.output || firstOutput !== undefined)) throw new Error('Invalid benchmark fixture');
      return [firstOutput ?? performance.now() - start, performance.now() - start];
    }
    for (let i = 0; i < 15; i++) await run();
    for (let i = 0; i < iterations; i++) {
      const [firstOutput, elapsed] = await run();
      first.push(firstOutput);
      elapsedMs += elapsed;
    }
    first.sort((a, b) => a - b);
    const q = p => first[Math.ceil(p * first.length) - 1].toFixed(3);
    const throughput = (size * iterations / 2 ** 20 / (elapsedMs / 1000)).toFixed(2);
    console.log([streaming, size, throughput, q(0.5), q(0.95)].join(','));
  }
}
