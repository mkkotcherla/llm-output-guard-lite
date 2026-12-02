import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOutputGuard, createStreamGuard, OutputGuardBlockedError } from 'llm-output-guard-lite';

const textGuard = createOutputGuard();
assert.equal(textGuard.assertSafe('Email user@example.test'), 'Email [REDACTED_EMAIL]');
assert.equal(textGuard.assertSafe('sk-exampleOnlySynthetic0123456789'), '[REDACTED_SECRET]');
assert.equal(textGuard.check('![Image](https://unapproved.test/image.png)').decision, 'BLOCK');

const links = createOutputGuard({ url: { hosts: ['docs.example.test'] } });
assert.equal(links.assertSafe('[Docs](https://docs.example.test/guide)'), '[Docs](https://docs.example.test/guide)');
assert.equal(links.assertSafe('[Docs](https://other.test/guide)'), '[BLOCKED_LINK]');

const json = createOutputGuard({ json: {
  fences: true,
  prose: true,
  unquotedKeys: true,
  trailingCommas: true,
  required: ['email'],
  fields: { email: { type: 'string', maxLength: 64 } }
} });
const body = 'Here is the result.\n{email: "user@example.test",}';
assert.deepEqual(json.repairJson(body).operations, ['PROSE', 'UNQUOTED_KEY', 'TRAILING_COMMA']);
assert.equal(json.assertSafe(body), '{"email":"[REDACTED_EMAIL]"}');
assert.throws(() => json.assertSafe('{"email":null}'), OutputGuardBlockedError);

const buffered = createStreamGuard({ mode: 'BLOCK' });
assert.equal(buffered.push('user@').output, '');
assert.equal(buffered.push('example.test').output, '');
assert.equal((await buffered.flush()).summary.decision, 'BLOCK');

const chunks = createOutputGuard({ streaming: 'INCREMENTAL' });
const output = [];
for await (const part of chunks.wrapStream(['Hello\n', 'user@', 'example.test'])) output.push(part);
assert.equal(output.join(''), 'Hello\n[REDACTED_EMAIL]');

const audits = [];
const shadow = createOutputGuard({ mode: 'SHADOW_AUDIT', audit: { callback: event => audits.push(event) } });
assert.equal(shadow.check('user@example.test').hypotheticalDecision, 'REDACT');
assert.equal(audits[0].decision, 'ALLOW');
assert.ok(!JSON.stringify(audits[0]).includes('user@example.test'));

const custom = createOutputGuard({
  keywords: ['internal-draft'],
  rules: { KEYWORD: { label: '[FILTERED]' } }
});
assert.equal(custom.assertSafe('internal-draft content'), '[FILTERED] content');

const plugin = createOutputGuard({
  plugins: [{ name: 'draft-policy', validate: ({ output }) => output.includes('internal-draft') ? { action: 'BLOCK' } : null }]
});
assert.equal((await plugin.checkAsync('internal-draft content')).decision, 'BLOCK');

const settings = JSON.parse(readFileSync(new URL('../industry-policies.json', import.meta.url), 'utf8'));
const guards = new Map(Object.entries(settings).map(([agent, config]) => [agent, createOutputGuard(config)]));
assert.equal(guards.get('customerSupport').check('user@example.test').decision, 'REDACT');
assert.equal(guards.get('finance').check('user@example.test').decision, 'BLOCK');

console.log('Policy, stream, plugin, and per-agent examples passed');
