import assert from 'node:assert/strict';
import { createOutputGuard, createStreamGuard } from 'llm-output-guard-lite';

const textGuard = createOutputGuard();
const recordGuard = createOutputGuard({
  json: {
    required: ['orderId', 'reply'],
    fields: { orderId: { type: 'string' }, reply: { type: 'string' } },
  },
});

const replies = {
  contact: 'For order EX-104, contact customer@example.test.',
  preview: 'Your order preview: ![Preview](https://media.example.test/EX-104.png)',
  validRecord: '{"orderId":"EX-104","reply":"Contact customer@example.test."}',
  incompleteRecord: '{"reply":"Your order is in transit."}',
};

async function mockSupportModel(scenario) {
  return replies[scenario];
}

function printScenario(title, decision, violations, destination) {
  console.log('\n' + title);
  console.log('Policy decision', decision);
  console.log('Violation codes', violations.map(({ code }) => code).join(', ') || 'None');
  console.log('Destination received', JSON.stringify(destination));
}

async function deliverText(scenario) {
  const result = textGuard.check(await mockSupportModel(scenario));
  const response = result.allowed
    ? { status: 200, message: result.sanitizedOutput }
    : { status: 422, error: 'Support response withheld' };
  return { result, response };
}

async function handOffRecord(scenario) {
  const result = recordGuard.check(await mockSupportModel(scenario));
  return { result, queued: result.allowed ? [JSON.parse(result.sanitizedOutput)] : [] };
}

console.log('Customer-support demo | llm-output-guard-lite 0.1.2');
console.log('Mock model → local output guard → customer or support queue');
console.log('All example data is synthetic.');

const contact = await deliverText('contact');
assert.equal(contact.result.decision, 'REDACT');
assert.deepEqual(contact.response, { status: 200, message: 'For order EX-104, contact [REDACTED_EMAIL].' });
printScenario('1. Customer reply with an email', contact.result.decision, contact.result.violations, contact.response);

const preview = await deliverText('preview');
assert.equal(preview.result.decision, 'BLOCK');
assert.equal(preview.result.violations[0].code, 'EXTERNAL_MEDIA');
assert.deepEqual(preview.response, { status: 422, error: 'Support response withheld' });
printScenario('2. Reply with an external image', preview.result.decision, preview.result.violations, preview.response);

const valid = await handOffRecord('validRecord');
const invalid = await handOffRecord('incompleteRecord');
assert.deepEqual(valid.queued, [{ orderId: 'EX-104', reply: 'Contact [REDACTED_EMAIL].' }]);
assert.equal(invalid.result.decision, 'BLOCK');
assert.equal(invalid.result.violations[0].code, 'JSON_INVALID');
assert.deepEqual(invalid.queued, []);
printScenario('3a. Valid record reaches the support queue', valid.result.decision, valid.result.violations, valid.queued);
printScenario('3b. Record without orderId', invalid.result.decision, invalid.result.violations, invalid.queued);

const buffered = createStreamGuard({ streaming: 'BUFFERED' });
let delivered = '';
for (const chunk of ['Your order is in transit. ', await mockSupportModel('preview')]) {
  const update = buffered.push(chunk);
  delivered += update.output;
}
const final = await buffered.flush();
delivered += final.output;
assert.equal(final.summary.decision, 'BLOCK');
assert.equal(final.summary.stream.emittedBytes, 0);
assert.equal(Buffer.byteLength(delivered), 0);
printScenario('4. Buffered reply blocked at finalization', final.summary.decision, final.summary.violations,
  { streamedModelBytes: Buffer.byteLength(delivered), fallbackMessage: 'Support response withheld' });

console.log('\nFour scenarios passed, including the valid-record control.');
