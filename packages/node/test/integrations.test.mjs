import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { createOutputGuard, wrapClient, OutputGuardBlockedError, OutputGuardConfigurationError, OutputGuardUnsupportedResponseError } from '../dist/index.js';

test('plugins run in priority and registration order and receive full output', async () => {
  const execution = [];
  const make = (name, priority, action) => ({
    name, priority, async validate({ output, signal }) {
      assert.equal(output, 'First\nSecond');
      assert.equal(signal.aborted, false);
      execution.push(name);
      return { action };
    }
  });
  const plugins = [make('last', 5, 'AUDIT'), make('a', 0, 'BLOCK'), make('b', 0, 'AUDIT')];
  const audit = [];
  const guard = createOutputGuard({ plugins, audit: { callback: event => audit.push(event) } });
  plugins[1].validate = () => null;
  assert.throws(() => guard.check('plain'), OutputGuardConfigurationError);
  const stream = guard.stream();
  stream.push('First\n');
  stream.push('Second');
  assert.deepEqual(execution, []);
  const result = await stream.flush();
  assert.deepEqual(execution, ['a', 'b', 'last']);
  assert.equal(result.output, '');
  assert.equal(result.summary.decision, 'BLOCK');
  assert.deepEqual(result.summary.violations.map(v => v.validator), execution);
  assert.equal(audit.length, 1);
});

test('plugin timeouts, malformed results, error privacy and shadow failure policy', async () => {
  const events = [];
  const reason = 'synthetic private plugin detail';
  const guard = createOutputGuard({ mode: 'SHADOW_AUDIT', audit: { callback: event => events.push(event) }, plugins: [
    { name: 'malformed', failMode: 'AUDIT', validate: () => ({ action: 'REDACT' }) },
    { name: 'timeout', timeoutMs: 5, validate: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => { void delay(1).then(() => reject(new Error(reason))); }, { once: true });
    }) },
    { name: 'throws', failMode: 'AUDIT', validate() { throw new Error(reason); } }
  ] });
  const result = await guard.checkAsync('clean');
  assert.equal(result.decision, 'BLOCK');
  assert.equal(result.hypotheticalDecision, 'BLOCK');
  assert.deepEqual(result.violations.map(item => item.code), ['PLUGIN_FAILURE', 'PLUGIN_FAILURE', 'PLUGIN_FAILURE']);
  assert.ok(!JSON.stringify(events).includes(reason));
  await delay(3);

  const shadow = createOutputGuard({ mode: 'SHADOW_AUDIT', plugins: [
    { name: 'business', validate: () => ({ action: 'BLOCK', severity: 'MEDIUM' }) }
  ] });
  const audited = await shadow.checkAsync('sample');
  assert.equal(audited.decision, 'ALLOW');
  assert.equal(audited.hypotheticalDecision, 'BLOCK');
  assert.equal(audited.sanitizedOutput, 'sample');
  const strict = createOutputGuard({ plugins: [{ name: 'strict', validate: () => ({ action: 'BLOCK' }) }] });
  await assert.rejects(strict.assertSafeAsync('sample'), OutputGuardBlockedError);
});

test('invalid plugin configuration and hard limits', async () => {
  const ok = { name: 'duplicate', validate: () => null };
  for (const plugins of [null, {}, [ok, ok], [null], [{ ...ok, timeoutMs: 0 }], [{ ...ok, priority: 0.1 }], [{ ...ok, failMode: 'REDACT' }], [{ name: 'invalid name' }]]) {
    assert.throws(() => createOutputGuard({ plugins }), OutputGuardConfigurationError);
  }
  const guard = createOutputGuard({ maxBytes: 2, plugins: [{ name: 'never', validate: () => assert.fail('must skip') }] });
  const result = await guard.checkAsync('sample');
  assert.equal(result.violations[0].code, 'BYTE_LIMIT');
});

const jsonResponse = payload => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });

test('pinned OpenAI SDK with mock transport checks all choices and refusals', async () => {
  const payload = { id: 'fixture', object: 'chat.completion', model: 'fixture', created: 0, usage: { total_tokens: 10 },
    choices: [
      { index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'Clean', refusal: null } },
      { index: 1, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: 'user@example.test', refusal: 'Ask help@example.test' } }
    ] };
  const client = new OpenAI({ apiKey: 'fixture-only', baseURL: 'https://mock.invalid', fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, '/chat/completions');
    assert.equal(JSON.parse(init.body).model, 'fixture');
    assert.equal(new Headers(init.headers).get('x-fixture'), 'mock');
    return jsonResponse(payload);
  } });
  const request = Object.freeze({ model: 'fixture', messages: [{ role: 'user', content: 'Test' }] });
  const wrapped = wrapClient(client);
  const result = await wrapped.chat.completions.create(request, { headers: { 'x-fixture': 'mock' } });
  assert.deepEqual(result.usage, payload.usage);
  assert.equal(result.choices[0].message.content, 'Clean');
  assert.equal(result.choices[1].message.content, '[REDACTED_EMAIL]');
  assert.equal(result.choices[1].message.refusal, 'Ask [REDACTED_EMAIL]');
  assert.equal(payload.choices[1].message.content, 'user@example.test');
});

test('pinned Anthropic SDK with mock transport checks every text block', async () => {
  const payload = { id: 'fixture', type: 'message', role: 'assistant', stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'user@example.test', citations: null }],
    usage: { input_tokens: 1, output_tokens: 2 } };
  const client = new Anthropic({ apiKey: 'fixture-only', baseURL: 'https://mock.invalid', fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, '/v1/messages');
    assert.equal(JSON.parse(init.body).max_tokens, 10);
    return jsonResponse(payload);
  } });
  const result = await wrapClient(client).messages.create({ model: 'fixture', max_tokens: 10, messages: [{ role: 'user', content: 'Test' }] });
  assert.deepEqual(result.usage, payload.usage);
  assert.equal(result.content[1].text, '[REDACTED_EMAIL]');
  assert.equal(payload.content[1].text, 'user@example.test');
});

test('adapters keep receiver and provider exceptions and block unsupported contracts', async () => {
  const failure = new Error('fixture provider exception');
  let payload;
  let called = 0;
  const client = { chat: { completions: { operation: 'mock', create(request) {
    assert.equal(this.operation, 'mock');
    called++;
    if (request.error) throw failure;
    return payload;
  } } } };
  const wrapped = wrapClient(client, { mode: 'BLOCK' }).chat.completions;
  await assert.rejects(wrapped.create({ error: true }), error => error === failure);
  for (const request of [{ stream: true }, { response_format: { type: 'json_schema' } },
    { modalities: ['audio'] }, { logprobs: true }]) {
    await assert.rejects(wrapped.create(request), OutputGuardUnsupportedResponseError);
  }
  assert.equal(called, 1);
  for (const message of [{ tool_calls: [{ function: { arguments: 'sample' } }] },
    { reasoning_content: 'sample' }, { content: [{ type: 'text', text: 'sample' }] }, { content: null }]) {
    payload = { choices: [{ message }] };
    await assert.rejects(wrapped.create({}), OutputGuardUnsupportedResponseError);
  }
  payload = { choices: [{ message: { content: 'user@example.test' } }] };
  await assert.rejects(wrapped.create({}), OutputGuardBlockedError);
  assert.throws(() => wrapClient({}), OutputGuardUnsupportedResponseError);
});

test('Anthropic rejects unsupported blocks and cross-block redactions that change segmentation', async () => {
  let content;
  const client = wrapClient({ messages: { create: () => ({ content }) } }).messages;
  for (const blocks of [[{ type: 'tool_use', input: {} }], [{ type: 'thinking', thinking: 'sample' }],
    [{ type: 'text', text: 'safe', citations: [{}] }], [{ type: 'text', text: 'user@' }, { type: 'text', text: 'example.test' }]]) {
    content = blocks;
    await assert.rejects(client.create({}), OutputGuardUnsupportedResponseError);
  }
  await assert.rejects(client.create({ output_config: { format: { type: 'json_schema' } } }), OutputGuardUnsupportedResponseError);
});
