const assert = require('node:assert/strict');
const { createOutputGuard } = require('llm-output-guard-lite');

const result = createOutputGuard().check('Contact user@example.test');
assert.equal(result.sanitizedOutput, 'Contact [REDACTED_EMAIL]');
console.log(result.sanitizedOutput);
