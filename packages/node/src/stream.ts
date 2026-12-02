import { createHmac, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { OutputGuardBlockedError, type Decision, type Mode, type OutputGuardResult, type OutputGuardViolation } from './index.js';

export type StreamChunk = string | Uint8Array;
export type StreamStrategy = 'BUFFERED' | 'INCREMENTAL' | 'PASSTHROUGH_AUDIT';
export interface StreamSummary extends Omit<OutputGuardResult, 'sanitizedOutput'> {
  stream: {
    status: 'COMPLETED' | 'BLOCKED' | 'ABORTED';
    inputBytes: number;
    emittedBytes: number;
    partialEmission: boolean;
  };
}
export interface StreamUpdate { output: string; summary?: StreamSummary }
interface Settings {
  mode: Mode;
  strategy: StreamStrategy;
  max: number;
  maxViolations: number;
  fingerprintSecret?: string;
  inspect(output: string): OutputGuardResult;
  inspectAsync(output: string, signal: AbortSignal): Promise<OutputGuardResult>;
  auditResult(result: OutputGuardResult, digest: string | undefined, stream: StreamSummary['stream']): void;
}

export function makeStream(settings: Settings) {
  const started = performance.now();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const controller = new AbortController();
  const hmac = settings.fingerprintSecret && createHmac('sha256', settings.fingerprintSecret);
  const violations: OutputGuardViolation[] = [];
  const detected = new Set<string>();
  let summary: StreamSummary | undefined;
  let finishing: Promise<StreamUpdate> | undefined;
  let dataType: 'string' | 'bytes' | undefined;
  let carried = '';
  let pending = '';
  let htmlTail = false;
  let inputBytes = 0;
  let encodedBytes = 0;
  let emittedBytes = 0;
  let decision: Decision = 'ALLOW';
  let hypothetical: Decision = 'ALLOW';

  function add(v: OutputGuardViolation): void {
    const key = v.code + ':' + v.validator;
    if (violations.length < settings.maxViolations && !detected.has(key)) {
      detected.add(key);
      violations.push(v);
    }
  }
  function merge(result: OutputGuardResult): void {
    for (const v of result.violations) add(v);
    if (result.decision !== 'ALLOW') decision = result.decision;
    if (result.hypotheticalDecision) hypothetical = result.hypotheticalDecision;
  }
  function finish(status: StreamSummary['stream']['status'], code?: 'STREAM_LIMIT' | 'STREAM_INPUT' | 'STREAM_ABORTED'): StreamSummary {
    if (summary) return summary;
    if (code) add({ code, validator: 'stream', severity: 'HIGH' });
    if (status !== 'COMPLETED') {
      decision = 'BLOCK';
      hypothetical = 'BLOCK';
    }
    pending = '';
    carried = '';
    const result: OutputGuardResult = {
      allowed: decision !== 'BLOCK', decision, sanitizedOutput: '', violations: violations.map(v => ({ ...v })),
      auditId: randomUUID(), latencyMs: performance.now() - started
    };
    if (settings.mode === 'SHADOW_AUDIT') result.hypotheticalDecision = hypothetical;
    const { sanitizedOutput: _output, ...metadata } = result;
    const stream = Object.freeze({ status, inputBytes, emittedBytes, partialEmission: status !== 'COMPLETED' && emittedBytes > 0 });
    result.violations.forEach(Object.freeze);
    Object.freeze(result.violations);
    summary = Object.freeze({ ...metadata, stream });
    if (status !== 'COMPLETED') controller.abort();
    const digest = status === 'COMPLETED' && hmac ? hmac.digest('hex') : undefined;
    settings.auditResult(result, digest, stream);
    return summary;
  }
  function emit(output: string): boolean {
    const bytes = Buffer.byteLength(output);
    if (emittedBytes + bytes > settings.max) return false;
    emittedBytes += bytes;
    return true;
  }
  function block(code: 'STREAM_LIMIT' | 'STREAM_INPUT', output = ''): StreamUpdate {
    return { output, summary: finish('BLOCKED', code) };
  }
  function accept(text: string): StreamUpdate {
    const bytes = Buffer.byteLength(text);
    if (inputBytes + bytes > settings.max) return block('STREAM_LIMIT');
    inputBytes += bytes;
    if (hmac) hmac.update(text);
    if (settings.strategy !== 'INCREMENTAL') {
      pending += text;
      if (settings.strategy === 'PASSTHROUGH_AUDIT') {
        emit(text);
        return { output: text };
      }
      return { output: '' };
    }

    const emitted: string[] = [];
    for (let start = 0; start < text.length;) {
      const newline = htmlTail ? -1 : text.indexOf('\n', start);
      const end = newline < 0 ? text.length : newline + 1;
      const part = text.slice(start, end);
      htmlTail ||= part.includes('<');
      if (pending.length + part.length > 2048) return block('STREAM_LIMIT', emitted.join(''));
      pending += part;
      start = end;
      if (newline < 0 || htmlTail) continue;

      const result = settings.inspect(pending);
      pending = '';
      merge(result);
      if (!result.allowed) return { output: emitted.join(''), summary: finish('BLOCKED') };
      if (!emit(result.sanitizedOutput)) return block('STREAM_LIMIT', emitted.join(''));
      emitted.push(result.sanitizedOutput);
    }
    return { output: emitted.join('') };
  }
  function push(chunk: StreamChunk): StreamUpdate {
    if (summary || finishing) throw new TypeError('Stream is finalizing or finalized');
    if (typeof chunk === 'string') {
      if (!chunk) return { output: '' };
      if (dataType === 'bytes') return block('STREAM_INPUT');
      if (chunk.length > settings.max) return block('STREAM_LIMIT');
      dataType = 'string';
      let text = carried + chunk;
      const last = text.charCodeAt(text.length - 1);
      const hold = last >= 0xd800 && last <= 0xdbff;
      carried = hold ? text.slice(-1) : '';
      if (hold) text = text.slice(0, -1);
      return accept(text);
    }
    if (!(chunk instanceof Uint8Array)) return block('STREAM_INPUT');
    if (!chunk.length) return { output: '' };
    if (dataType === 'string') return block('STREAM_INPUT');
    if (encodedBytes + chunk.length > settings.max) return block('STREAM_LIMIT');
    dataType = 'bytes';
    encodedBytes += chunk.length;
    let text: string;
    try { text = decoder.decode(chunk, { stream: true }); }
    catch { return block('STREAM_INPUT'); }
    return accept(text);
  }
  async function complete(): Promise<StreamUpdate> {
    let tail = carried;
    if (dataType === 'bytes') {
      try { tail = decoder.decode(); }
      catch { return block('STREAM_INPUT'); }
    }
    const last = accept(tail);
    if (last.summary) return last;

    const result = settings.strategy === 'BUFFERED'
      ? await settings.inspectAsync(pending, controller.signal)
      : settings.inspect(pending);
    if (summary) return { output: '', summary };
    merge(result);
    if (!result.allowed) return { output: last.output, summary: finish('BLOCKED') };
    const output = settings.strategy === 'PASSTHROUGH_AUDIT' ? '' : result.sanitizedOutput;
    if (!emit(output)) return block('STREAM_LIMIT', last.output);
    return { output: last.output + output, summary: finish('COMPLETED') };
  }
  async function flush(): Promise<StreamUpdate> {
    if (summary) return { output: '', summary };
    if (finishing) return { output: '', summary: (await finishing).summary };
    // Assign the promise before complete can invoke a reentrant audit callback.
    finishing = Promise.resolve().then(() => summary ? { output: '', summary } : complete());
    return finishing;
  }
  return {
    push,
    flush,
    abort: () => finish('ABORTED', 'STREAM_ABORTED'),
    get summary() { return summary; }
  };
}

function enforce(update: StreamUpdate): void {
  if (update.summary && !update.summary.allowed) {
    const { stream: _stream, ...result } = update.summary;
    throw new OutputGuardBlockedError({ ...result, sanitizedOutput: '' });
  }
}

export function streamMethods(make: () => ReturnType<typeof makeStream>) {
  return {
    wrapStream(iterable: AsyncIterable<StreamChunk> | Iterable<StreamChunk>): AsyncGenerator<string, StreamSummary> {
      const session = make();
      const iterator = (async function* (): AsyncGenerator<string, StreamSummary> {
        try {
          for await (const chunk of iterable) {
            if (session.summary?.stream.status === 'ABORTED') return session.summary;
            const update = session.push(chunk);
            if (update.output) yield update.output;
            enforce(update);
          }
          const update = await session.flush();
          if (update.summary?.stream.status === 'ABORTED') return update.summary;
          if (update.output) yield update.output;
          enforce(update);
          return update.summary!;
        } finally {
          if (!session.summary) session.abort();
        }
      })();
      const close = iterator.return.bind(iterator);
      iterator.return = value => {
        // A generator queues return behind an active next(). Signal the session immediately.
        session.abort();
        return close(value);
      };
      return iterator;
    },
    createTransformStream() {
      const session = make();
      let readable: import('node:stream/web').ReadableStreamDefaultController<string>;
      let writable: import('node:stream/web').WritableStreamDefaultController;
      let done = false;
      let drained: (() => void) | undefined;
      const resume = () => { const resolve = drained; drained = undefined; resolve?.(); };
      function abort(reason: unknown) {
        session.abort();
        resume();
        if (!done) { done = true; readable.error(reason); }
      }
      const reader = new ReadableStream<string>({
        start(controller) { readable = controller; },
        pull: resume,
        cancel(reason) {
          done = true;
          session.abort();
          resume();
          writable.error(reason);
        }
      });
      async function deliver(update: StreamUpdate): Promise<void> {
        if (!done && update.output) {
          readable.enqueue(update.output);
          if (readable.desiredSize === 0) await new Promise<void>(resolve => { drained = resolve; });
        }
        if (done) return;
        try { enforce(update); } catch (error) {
          if (!done) { done = true; readable.error(error); }
          throw error;
        }
      }
      const writer = new WritableStream<StreamChunk>({
        start(controller) {
          writable = controller;
          // Node's WritableStream controller exposes this standard property.
          const { signal } = controller as typeof controller & { signal?: AbortSignal };
          signal?.addEventListener('abort', () => abort(signal.reason), { once: true });
        },
        write(chunk) { return deliver(session.push(chunk)); },
        abort,
        async close() {
          const update = await session.flush();
          if (done) return;
          await deliver(update);
          if (done) return;
          done = true;
          readable.close();
        }
      });
      return { readable: reader, writable: writer };
    }
  };
}
