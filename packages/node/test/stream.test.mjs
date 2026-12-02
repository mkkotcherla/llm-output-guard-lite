import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { ReadableStream } from 'node:stream/web';
import { test } from 'node:test';
import { createOutputGuard, createStreamGuard, OutputGuardBlockedError, OutputGuardConfigurationError } from '../dist/index.js';

async function gather(chunks, config) {
  const session = createStreamGuard(config);
  let output = '';
  for (const chunk of chunks) {
    const update = session.push(chunk);
    output += update.output;
    if (update.summary) break;
  }
  const final = await session.flush();
  return { output: output + final.output, summary: final.summary };
}
function split(input, size) {
  return Array.from({ length: Math.ceil(input.length / size) }, (_, i) => input.slice(i * size, (i + 1) * size));
}
function randomSplit(input) {
  const result = [];
  let seed = 4711;
  for (let i = 0; i < input.length;) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const next = i + 1 + seed % 23;
    result.push(input.slice(i, next));
    i = next;
  }
  return result;
}

const vectors = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/stream.json', import.meta.url), 'utf8'));
for (const vector of vectors) {
  test(vector.name, async () => {
    const result = await gather(vector.chunks, vector.config);
    assert.equal(result.output, vector.output);
    assert.equal(result.summary.decision, vector.decision);
    assert.equal(result.summary.hypotheticalDecision, vector.hypotheticalDecision);
    assert.equal(result.summary.stream.status, vector.status);
    assert.equal(result.summary.stream.partialEmission, vector.partialEmission);
  });
}

test('buffered and incremental emit the expected safe output across arbitrary splits', async () => {
  const input = 'Hello 👋\nContact user@example.test and 4111 1111 1111 1111\n' +
    'sk-' + 'Synthetic'.repeat(85) + '\n[Link](https://example.test/?e=user%40example.test)\n';
  const expected = 'Hello 👋\nContact [REDACTED_EMAIL] and [REDACTED_CARD]\n[REDACTED_SECRET]\n[BLOCKED_LINK]\n';
  const splits = [split(input, 1), split(input, 3), split(input, 17), randomSplit(input)];
  for (let i = 0; i <= input.length; i++) splits.push([input.slice(0, i), input.slice(i)]);
  for (const streaming of ['BUFFERED', 'INCREMENTAL']) {
    for (const chunks of splits) {
      const result = await gather(chunks, { streaming });
      assert.equal(result.output, expected);
      assert.equal(result.summary.decision, 'REDACT');
      assert.equal(result.summary.stream.inputBytes, Buffer.byteLength(input));
      assert.equal(result.summary.stream.emittedBytes, Buffer.byteLength(expected));
    }
  }
});

test('incremental withholds active candidates and keeps earlier safe output on a late block', async () => {
  const stream = createStreamGuard({ streaming: 'INCREMENTAL' });
  assert.equal(stream.push('Safe line\nuser@ex').output, 'Safe line\n');
  assert.equal(stream.push('ample.test').output, '');
  const update = stream.push('\nText\n<img\nsrc="https://example.test/x">\n');
  assert.equal(update.output, '[REDACTED_EMAIL]\nText\n');
  assert.equal(update.summary, undefined);
  const final = await stream.flush();
  assert.equal(final.output, '');
  assert.equal(final.summary.stream.status, 'BLOCKED');
  assert.equal(final.summary.stream.partialEmission, true);
  assert.throws(() => stream.push('later'), TypeError);
});

test('buffered block emits no output and only one final event', async () => {
  const audit = [];
  const stream = createStreamGuard({ audit: { callback: event => audit.push(event) } });
  assert.deepEqual(stream.push('ordinary\n'), { output: '' });
  assert.deepEqual(stream.push('![image](https://example.test/x)'), { output: '' });
  const [first, repeat] = await Promise.all([stream.flush(), stream.flush()]);
  assert.equal(first.output, '');
  assert.equal(repeat.summary, first.summary);
  assert.equal(first.summary.stream.partialEmission, false);
  assert.equal(audit.length, 1);
  assert.ok(!Object.hasOwn(audit[0], 'sanitizedOutput'));
  assert.equal(stream.abort(), stream.summary);
});

test('incremental ambiguous and oversized candidates are withheld', async () => {
  for (const text of ['![unclosed', '<img src="https://example.test', 'sk-' + 'x'.repeat(2100)]) {
    const result = await gather(split(text, 17), { streaming: 'INCREMENTAL' });
    assert.equal(result.output, '');
    assert.equal(result.summary.decision, 'BLOCK');
  }
  const options = { streaming: 'INCREMENTAL', rules: { EXTERNAL_MEDIA: { action: 'REDACT' } } };
  const result = await gather(split('hello\n<img\nsrc="https://example.test/x">', 1), options);
  assert.equal(result.output, 'hello\n[BLOCKED_EXTERNAL_MEDIA]');
});

test('UTF-8 encoding boundaries and malformed chunks', async () => {
  const text = '\uFEFFनमस्ते 👋 user@example.test\n';
  const bytes = Buffer.from(text);
  for (let i = 0; i <= bytes.length; i++) {
    const result = await gather([bytes.subarray(0, i), bytes.subarray(i)], { streaming: 'INCREMENTAL' });
    assert.equal(result.output, '\uFEFFनमस्ते 👋 [REDACTED_EMAIL]\n');
  }
  for (const chunks of [[Buffer.from([0xf0])], [Buffer.from([0xff])], ['a', Buffer.from('b')], [null]]) {
    const result = await gather(chunks);
    assert.equal(result.output, '');
    assert.equal(result.summary.violations[0].code, 'STREAM_INPUT');
  }
});

test('cumulative input and sanitized output budgets are enforced', async () => {
  const input = await gather(['12345', '67890'], { maxBytes: 9 });
  assert.equal(input.summary.violations[0].code, 'STREAM_LIMIT');
  assert.equal(input.output, '');
  const output = await gather(['abc\n', 'abc\n'], { maxBytes: 24, streaming: 'INCREMENTAL', sensitiveLiterals: ['abc'] });
  assert.equal(output.output, '[REDACTED_SECRET]\n');
  assert.equal(output.summary.stream.partialEmission, true);
  assert.equal(output.summary.violations.at(-1).code, 'STREAM_LIMIT');
});

test('shadow passthrough reports hypothetical decision and a stream HMAC', async () => {
  const events = [];
  const secret = 'synthetic-key';
  const stream = createStreamGuard({ mode: 'SHADOW_AUDIT', streaming: 'PASSTHROUGH_AUDIT',
    audit: { fingerprintSecret: secret, callback: event => events.push(event) }
  });
  const text = 'Hello 👋 user@example.test';
  assert.equal(split(text, 1).map(chunk => stream.push(chunk).output).join(''), text);
  assert.equal((await stream.flush()).summary.hypotheticalDecision, 'REDACT');
  assert.equal(events[0].fingerprint, createHmac('sha256', secret).update(text).digest('hex'));
  assert.equal(events[0].stream.status, 'COMPLETED');
  assert.ok(!JSON.stringify(events).includes('user@example.test'));

  const result = await gather(['12345', '67890'], { mode: 'SHADOW_AUDIT', streaming: 'PASSTHROUGH_AUDIT', maxBytes: 9 });
  assert.equal(result.output, '12345');
  assert.equal(result.summary.stream.partialEmission, true);
});

test('unsupported stream configurations fail at creation', () => {
  for (const options of [{ streaming: 'passthrough' }, { streaming: 'PASSTHROUGH_AUDIT' },
    { streaming: 'INCREMENTAL', json: {} }, { streaming: 'INCREMENTAL', mode: 'BLOCK' },
    { streaming: 'INCREMENTAL', mode: 'SHADOW_AUDIT' },
    { streaming: 'INCREMENTAL', keywords: ['two\nlines'] },
    { streaming: 'INCREMENTAL', plugins: [{ name: 'mock', validate: () => null }] }]) {
    assert.throws(() => createStreamGuard(options), OutputGuardConfigurationError);
  }
});

test('iterators preserve upstream exceptions and close on cancellation or blocks', async () => {
  const audit = [];
  const guard = createOutputGuard({ streaming: 'INCREMENTAL', audit: { callback: event => audit.push(event) } });
  const upstream = new Error('synthetic upstream error');
  let cleanup = 0;
  async function* source() {
    try { yield 'hello\n'; throw upstream; }
    finally { cleanup++; }
  }
  const it = guard.wrapStream(source());
  assert.equal((await it.next()).value, 'hello\n');
  await assert.rejects(it.next(), error => error === upstream);
  assert.equal(audit[0].stream.status, 'ABORTED');
  const cancel = guard.wrapStream(source());
  assert.equal((await cancel.next()).value, 'hello\n');
  await cancel.return();
  assert.equal(cleanup, 2);
  assert.equal(audit[1].stream.partialEmission, true);
  const blocked = createOutputGuard().wrapStream(['hello\n', '![bad']);
  await assert.rejects(blocked.next(), OutputGuardBlockedError);
});

test('web stream integration supports piping, blocks and cancellation', async () => {
  const source = chunks => new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    controller.close();
  } });
  const guard = createOutputGuard({ streaming: 'INCREMENTAL' });
  const transformed = source(['hello\n', 'user@', 'example.test']).pipeThrough(guard.createTransformStream());
  const out = [];
  for await (const chunk of transformed) out.push(chunk);
  assert.equal(out.join(''), 'hello\n[REDACTED_EMAIL]');

  const blocked = source(['hello\n', '![bad']).pipeThrough(createOutputGuard().createTransformStream());
  await assert.rejects(blocked.getReader().read(), OutputGuardBlockedError);
  const later = source(['hello\n![bad\n']).pipeThrough(guard.createTransformStream()).getReader();
  assert.equal((await later.read()).value, 'hello\n');
  await assert.rejects(later.read(), OutputGuardBlockedError);

  const events = [];
  const stream = createOutputGuard({ audit: { callback: e => events.push(e) } }).createTransformStream();
  const writer = stream.writable.getWriter();
  await writer.write('buffered');
  await stream.readable.cancel('synthetic cancellation');
  await assert.rejects(writer.closed, value => value === 'synthetic cancellation');
  assert.equal(events[0].stream.status, 'ABORTED');
});

test('abort while a buffered plugin is pending cancels it and discards buffered output', async () => {
  let begin;
  let signal;
  let reentered;
  const events = [];
  const started = new Promise(resolve => { begin = resolve; });
  const stream = createStreamGuard({ audit: { callback: e => events.push(e) },
    plugins: [{ name: 'mock', timeoutMs: 1000,
    validate(ctx) {
      signal = ctx.signal;
      signal.addEventListener('abort', () => { reentered = stream.abort(); });
      begin();
      return new Promise(() => {});
    }
  }] });
  stream.push('synthetic');
  const flushing = stream.flush();
  await started;
  const aborted = stream.abort();
  assert.equal(signal.aborted, true);
  assert.equal(reentered, aborted);
  assert.equal(events.length, 1);
  assert.equal((await flushing).summary, aborted);
  assert.equal((await flushing).output, '');
});

test('iterator return cancels active buffered validation before the plugin timeout', async () => {
  let begin;
  let signal;
  const started = new Promise(resolve => { begin = resolve; });
  const guard = createOutputGuard({ plugins: [{ name: 'mock', timeoutMs: 1000,
    validate(ctx) { signal = ctx.signal; begin(); return new Promise(() => {}); }
  }] });
  const iterator = guard.wrapStream(['synthetic']);
  const next = iterator.next();
  await started;
  const closing = iterator.return();
  assert.equal(signal.aborted, true);
  assert.equal((await next).value.stream.status, 'ABORTED');
  assert.equal((await closing).done, true);
});
