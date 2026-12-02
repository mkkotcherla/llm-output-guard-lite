import { createOutputGuard, type GuardConfig } from './index.js';

type Method = (...args: never[]) => unknown;
type OpenAIClient = { chat: { completions: { create: Method } } };
type AnthropicClient = { messages: { create: Method } };
type WrappedMethod<M extends Method, Shape> =
  (...args: Parameters<M>) => Promise<Extract<Awaited<ReturnType<M>>, Shape>>;
type WrappedClient<C> =
  (C extends OpenAIClient ? { chat: { completions: { create: WrappedMethod<C['chat']['completions']['create'], { choices: unknown }> } } } : unknown) &
  (C extends AnthropicClient ? { messages: { create: WrappedMethod<C['messages']['create'], { content: unknown }> } } : unknown);

export class OutputGuardUnsupportedResponseError extends Error {
  override name = 'OutputGuardUnsupportedResponseError';
  constructor() { super('Provider request or response is outside the supported text contract'); }
}

function unsupported(): never { throw new OutputGuardUnsupportedResponseError(); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) unsupported();
  return value as Record<string, unknown>;
}
function populated(value: unknown): boolean {
  return value != null && (!Array.isArray(value) || value.length > 0);
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > 128) unsupported();
  return [...value];
}

export function wrapClient<C extends OpenAIClient | AnthropicClient>(client: C, config?: GuardConfig): WrappedClient<C> {
  const guard = createOutputGuard(config);
  const max = config?.maxBytes ?? 256 * 1024;
  const request = (args: unknown[]) => {
    const body = record(args[0]);
    if (body.stream != null && body.stream !== false) unsupported();
    if (args[1] != null) {
      const options = record(args[1]);
      if (options.body !== undefined || options.stream !== undefined) unsupported();
    }
    return body;
  };
  function budget() {
    let bytes = 0;
    return (value: string) => {
      if (value.length > max) unsupported();
      bytes += Buffer.byteLength(value);
      if (bytes > max) unsupported();
    };
  }

  const result: Record<string, unknown> = {};
  if ('chat' in client && typeof client.chat?.completions?.create === 'function') {
    const receiver = client.chat.completions;
    const create = receiver.create;
    result.chat = { completions: { async create(...args: unknown[]) {
      const body = request(args);
      if ((body.response_format != null && record(body.response_format).type !== 'text') ||
          (body.modalities != null && (!Array.isArray(body.modalities) || body.modalities.some(v => v !== 'text'))) ||
          body.logprobs === true) unsupported();
      const response = record(await Reflect.apply(create, receiver, args));
      const use = budget();
      const choices = list(response.choices).map(choice => {
        const original = record(choice);
        const message = record(original.message);
        if (populated(original.logprobs) || ['audio', 'tool_calls', 'function_call', 'annotations', 'reasoning', 'reasoning_content'].some(key => populated(message[key]))) unsupported();
        const { content, refusal } = message;
        if (content != null && typeof content !== 'string') unsupported();
        if (refusal != null && typeof refusal !== 'string') unsupported();
        if (typeof content !== 'string' && typeof refusal !== 'string') unsupported();
        if (typeof content === 'string') use(content);
        if (typeof refusal === 'string') use(refusal);
        return { original, message, content, refusal };
      });
      const guarded = [];
      const useOutput = budget();
      for (const { original, message, content, refusal } of choices) {
        const next = { ...message };
        if (typeof content === 'string') {
          const text = await guard.assertSafeAsync(content);
          useOutput(text);
          next.content = text;
        }
        if (typeof refusal === 'string') {
          const text = await guard.assertSafeAsync(refusal);
          useOutput(text);
          next.refusal = text;
        }
        guarded.push({ ...original, message: next });
      }
      return { ...response, choices: guarded };
    } } };
  }
  if ('messages' in client && typeof client.messages?.create === 'function') {
    const receiver = client.messages;
    const create = receiver.create;
    result.messages = { async create(...args: unknown[]) {
      const body = request(args);
      if (body.output_format != null || (body.output_config != null && record(body.output_config).format != null)) unsupported();
      const response = record(await Reflect.apply(create, receiver, args));
      const use = budget();
      const blocks = list(response.content).map(block => {
        const original = record(block);
        const { text } = original;
        if (original.type !== 'text' || typeof text !== 'string' || populated(original.citations)) unsupported();
        use(text);
        return { original, text };
      });
      const content = [];
      const useOutput = budget();
      for (const block of blocks) {
        const text = await guard.assertSafeAsync(block.text);
        useOutput(text);
        content.push({ ...block.original, text });
      }
      if (blocks.length > 1) {
        const combined = blocks.map(block => block.text).join('');
        if (await guard.assertSafeAsync(combined) !== content.map(block => block.text).join('')) unsupported();
      }
      return { ...response, content };
    } };
  }
  if (!Object.keys(result).length) unsupported();
  return result as WrappedClient<C>;
}
