import type OpenAI from 'openai';
import type Anthropic from '@anthropic-ai/sdk';
import { wrapClient } from '../dist/index.js';

export async function guardedChat(client: OpenAI) {
  const response = await wrapClient(client).chat.completions.create({
    model: 'fixture', messages: [{ role: 'user', content: 'Hello' }]
  });
  return response.choices.map(choice => choice.message.content);
}

export async function guardedMessage(client: Anthropic) {
  const response = await wrapClient(client).messages.create({
    model: 'fixture', max_tokens: 128, messages: [{ role: 'user', content: 'Hello' }]
  });
  return response.content.flatMap(block => block.type === 'text' ? [block.text] : []);
}
