import type { Severity } from './index.js';

export interface PluginFinding {
  action: 'BLOCK' | 'AUDIT';
  severity?: Severity;
}
export interface OutputGuardPlugin {
  name: string;
  priority?: number;
  timeoutMs?: number;
  failMode?: 'BLOCK' | 'AUDIT';
  validate(context: { output: string; signal: AbortSignal }): PluginFinding | null | Promise<PluginFinding | null>;
}

export async function runPlugin(plugin: OutputGuardPlugin, output: string, parent?: AbortSignal): Promise<PluginFinding | null> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (parent?.aborted) stop();
  parent?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, plugin.timeoutMs ?? 100);
  try {
    const cancelled = new Promise<never>((_, reject) => {
      const fail = () => reject(new Error('Plugin cancelled'));
      if (controller.signal.aborted) fail();
      else controller.signal.addEventListener('abort', fail, { once: true });
    });
    const work = Promise.resolve().then(() => controller.signal.aborted ? null : plugin.validate({ output, signal: controller.signal }));
    const result = await Promise.race([cancelled, work]);
    if (result === null) return null;
    if (!result || ![Object.prototype, null].includes(Object.getPrototypeOf(result)) ||
        Object.keys(result).some(key => key !== 'action' && key !== 'severity') ||
        !['BLOCK', 'AUDIT'].includes(result.action) ||
        (result.severity !== undefined && !['LOW', 'MEDIUM', 'HIGH'].includes(result.severity))) throw new Error('Invalid plugin result');
    return { action: result.action, severity: result.severity };
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', stop);
  }
}
