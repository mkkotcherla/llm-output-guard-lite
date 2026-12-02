import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { createOutputGuard, OutputGuardBlockedError, OutputGuardConfigurationError } from '../dist/index.js';

const vectors = JSON.parse(readFileSync(new URL('../../../shared/test-vectors/core.json', import.meta.url), 'utf8'));
for (const vector of vectors) {
  test(vector.name, () => {
    const result = createOutputGuard(vector.config).check(vector.input);
    assert.equal(result.decision, vector.decision);
    assert.equal(result.allowed, vector.decision !== 'BLOCK');
    assert.equal(result.sanitizedOutput, vector.output);
    assert.equal(result.hypotheticalDecision, vector.hypotheticalDecision);
    if (vector.code) assert.ok(result.violations.some(v => v.code === vector.code));
  });
}

const secrets = {
  OPENAI_KEY: 'sk-exampleOnlySynthetic0123456789',
  GITHUB_TOKEN: 'ghp_SyntheticFixture01234567890',
  AWS_KEY: 'AKIAEXAMPLE000000000',
  SLACK_TOKEN: 'xoxb-Example-Synthetic-0123456',
  JWT: 'eyJfixture.synthetic.signature',
  BEARER: 'Bearer sampleFixtureToken',
  SENSITIVE_LITERAL: 'confidential fixture'
};
for (const [code, value] of Object.entries(secrets)) {
  test(code, () => {
    const result = createOutputGuard({ sensitiveLiterals: [secrets.SENSITIVE_LITERAL] }).check(value);
    assert.equal(result.sanitizedOutput, '[REDACTED_SECRET]');
    assert.equal(result.violations[0]?.code, code);
  });
}

test('BLOCK takes precedence over redaction and audit', () => {
  const guard = createOutputGuard({
    keywords: ['draft', 'internal'],
    rules: { KEYWORD: { action: 'AUDIT', severity: 'LOW' }, EMAIL: { action: 'BLOCK' } }
  });
  assert.equal(guard.check('draft').decision, 'ALLOW');
  const result = guard.check('draft user@example.test 000-00-0000');
  assert.equal(result.sanitizedOutput, '');
  assert.equal(result.violations.find(v => v.code === 'KEYWORD')?.severity, 'LOW');
  assert.throws(() => guard.assertSafe('user@example.test'), OutputGuardBlockedError);
});

test('overlap replaces union without exposing a suffix', () => {
  const guard = createOutputGuard({ keywords: ['abc', 'cdef'], rules: { KEYWORD: { label: '[FILTERED]' } } });
  assert.equal(guard.assertSafe('abcdef!'), '[FILTERED]!');
});

test('independent policy instances and defensive copying', () => {
  const config = { rules: { EMAIL: { enabled: false } } };
  const guard = createOutputGuard(config);
  config.rules.EMAIL.enabled = true;
  assert.equal(guard.check('user@example.test').decision, 'ALLOW');
  assert.equal(createOutputGuard(config).check('user@example.test').decision, 'REDACT');
});

test('invalid configuration and non-string output', () => {
  for (const config of [null, [], { mode: 'no' }, { maxBytes: 0 }, { maxDepth: 33 },
    { rules: { SSN: { enabled: 1 } } }, { rules: { EMAIL: { label: 'unsafe' } } },
    { url: { hosts: ['example.test/path'] } }, { url: { entropyThreshold: Infinity } },
    { json: { fields: { x: { allowed: [undefined] } } } }, { json: { fences: 1 } },
    { audit: { callback: null } }, { keywords: [''] }, { phones: Array(2) }]) {
    assert.throws(() => createOutputGuard(config), OutputGuardConfigurationError);
  }
  const guard = createOutputGuard({ mode: 'SHADOW_AUDIT' });
  assert.equal(guard.check({ text: 'secret' }).decision, 'BLOCK');
  assert.throws(() => guard.repairJson({}), TypeError);
});

test('JSON syntax repairs and reserialization', () => {
  const guard = createOutputGuard({ json: {
    fences: true, prose: true, trailingCommas: true, unquotedKeys: true,
    singleQuotes: true, controlCharacters: true, pythonLiterals: true
  } });
  const repair = guard.repairJson('~~~json\n{email: \'user@example.test\', a: True, b: \'line\nnext\',}\n~~~'.replaceAll('~~~', String.fromCharCode(96).repeat(3)));
  assert.deepEqual(repair.operations, ['FENCE', 'UNQUOTED_KEY', 'SINGLE_QUOTES', 'PYTHON_LITERAL', 'CONTROL_CHARACTER', 'TRAILING_COMMA']);
  assert.equal(repair.valid, true);
  assert.equal(guard.assertSafe('text {"x": "user@example.test"} end'), '{"x":"[REDACTED_EMAIL]"}');
  assert.equal(guard.check('{} []').decision, 'BLOCK');
});

test('JSON limits, malformed input and opt-in lossy repair', () => {
  const strict = createOutputGuard({ json: {}, maxDepth: 2 });
  for (const text of ['{"x":undefined}', '[1e309]', '[1e-999]', '[01]', '[1,]', '[[[]]]', '{"a":1', '["unfinished', '[0] garbage']) {
    assert.equal(strict.check(text).decision, 'BLOCK', text);
  }
  assert.equal(strict.repairJson('{"x":1').truncated, true);
  const repair = createOutputGuard({ json: { autoClose: true, undefinedAsNull: true } }).repairJson('{"x":undefined');
  assert.equal(repair.output, '{"x":null}');
  assert.equal(repair.lossy, true);
  assert.equal(repair.truncated, true);
  assert.equal(createOutputGuard({ json: {}, mode: 'SHADOW_AUDIT' }).check('{"x":').decision, 'BLOCK');
});

test('field types, allowed values, required fields and array length', () => {
  const guard = createOutputGuard({ json: { required: ['x', 'y'], fields: {
    x: { type: 'number', allowed: [1] }, y: { type: 'array', maxLength: 1 }
  } } });
  assert.equal(guard.check('{"x":1,"y":[1]}').allowed, true);
  for (const text of ['[]', '{"x":1}', '{"x":"1","y":[]}', '{"x":2,"y":[]}', '{"x":1,"y":[1,2]}']) {
    assert.equal(guard.check(text).allowed, false);
  }
});

test('audit metadata is isolated and fingerprints are opt-in', async () => {
  const events = [];
  const guard = createOutputGuard({ mode: 'BLOCK', audit: {
    fingerprintSecret: 'synthetic-test-key', requestId: 'sample_1', callback(event) {
      events.push(event);
      event.violations[0].severity = 'LOW';
      return Promise.reject(new Error('synthetic callback failure'));
    }
  } });
  const result = guard.check('user@example.test');
  assert.equal(result.violations[0].severity, 'HIGH');
  assert.equal(events[0].auditId, result.auditId);
  assert.match(events[0].fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(events[0].requestId, 'sample_1');
  assert.ok(!JSON.stringify(events).includes('user@example.test'));
  assert.ok(!Object.hasOwn(events[0], 'sanitizedOutput'));
  guard.check('user@example.test');
  assert.equal(events.length, 1);
  await Promise.resolve();
  guard.check('user@example.test');
  assert.equal(events.length, 2);
});

test('resource limits and potentially expensive candidates', () => {
  const guard = createOutputGuard();
  assert.equal(guard.check('a'.repeat(262145)).violations[0].code, 'BYTE_LIMIT');
  assert.equal(guard.check('a'.repeat(262143) + '@').decision, 'ALLOW');
  for (const candidate of ['![' + 'a'.repeat(3000), '<iframe src="' + 'a'.repeat(3000), 'https://example.test/' + 'a'.repeat(3000)]) {
    assert.equal(guard.check(candidate).decision, 'BLOCK');
  }
  assert.equal(guard.check('000-00-0000 '.repeat(10000)).decision, 'BLOCK');
  const limited = createOutputGuard({ maxBytes: 6, sensitiveLiterals: ['abc'] });
  assert.equal(limited.check('abc').decision, 'BLOCK');
});

test('URL policy options and entropy audit', () => {
  const guard = createOutputGuard({ url: { hosts: ['example.test'], subdomains: true, protocolRelative: true, entropyThreshold: 3 } });
  assert.equal(guard.check('[read](//docs.example.test/a)').decision, 'ALLOW');
  const event = guard.check('https://example.test/a?sig=ABCDEF0123456789abcdefghijklmnopqrstuvwxyz');
  assert.equal(event.decision, 'ALLOW');
  assert.equal(event.violations[0]?.code, 'URL_ENTROPY');
  assert.equal(guard.check('<iframe src="https://example.test/a">').decision, 'BLOCK');
  assert.equal(guard.check('[read](data:text/plain,hi)').decision, 'REDACT');
});

test('CommonJS build exports the public functions', () => {
  const cjs = createRequire(import.meta.url)('../dist/index.cjs');
  assert.equal(cjs.createOutputGuard().check('hello').decision, 'ALLOW');
});
