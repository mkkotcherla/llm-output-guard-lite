import assert from 'node:assert/strict';
import { createOutputGuard } from 'llm-output-guard-lite';

async function respond(input, inputGuard, model, outputGuard) {
  const prompt = await inputGuard.assertSafe(input);
  const completion = await model(prompt);
  return outputGuard.assertSafe(completion);
}

// Substitute your own input validator and model. This example runs without services.
const mockInputGuard = {
  assertSafe(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Input rejected');
    return text.trim();
  }
};
const mockModel = async () => 'Contact user@example.test';
const outputGuard = createOutputGuard();

assert.equal(await respond(' help ', mockInputGuard, mockModel, outputGuard), 'Contact [REDACTED_EMAIL]');
await assert.rejects(respond('', mockInputGuard, mockModel, outputGuard), /Input rejected/);
console.log('Input and output guard integration passed');
