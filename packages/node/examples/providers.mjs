import { wrapClient } from '../dist/index.js';

const fixtureClient = {
  chat: { completions: { async create() {
    return { id: 'openai-example', choices: [{ message: { content: 'Try user@example.test' } }] };
  } } },
  messages: { async create() {
    return { id: 'anthropic-example', content: [{ type: 'text', text: 'Contact user@example.test' }] };
  } }
};

const guarded = wrapClient(fixtureClient);
console.log((await guarded.chat.completions.create({ model: 'fixture' })).choices[0].message.content);
console.log((await guarded.messages.create({ model: 'fixture' })).content[0].text);
