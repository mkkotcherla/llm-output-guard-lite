import { createHmac, randomUUID } from 'node:crypto';
import { runPlugin, type OutputGuardPlugin } from './plugin.js';
import { makeStream, streamMethods, type StreamStrategy, type StreamSummary } from './stream.js';
import { performance } from 'node:perf_hooks';
import { hostname, labels, textHits, urlHits, type Code, type Hit, type UrlPolicy } from './inspect.js';
import { depthLimit, parseJson, validate, type JsonPolicy, type JsonRepair } from './json.js';

export { wrapClient, OutputGuardUnsupportedResponseError } from './adapter.js';
export type { JsonPolicy, JsonRepair } from './json.js';
export type { UrlPolicy } from './inspect.js';
export type { OutputGuardPlugin, PluginFinding } from './plugin.js';
export type { StreamChunk, StreamStrategy, StreamSummary, StreamUpdate } from './stream.js';

export type Action = 'BLOCK' | 'REDACT' | 'AUDIT';
export type Decision = 'ALLOW' | 'REDACT' | 'BLOCK';
export type Mode = 'REDACT' | 'BLOCK' | 'SHADOW_AUDIT';
export type Severity = 'LOW' | 'MEDIUM' | 'HIGH';
export type ViolationCode = Code | 'INPUT_TYPE' | 'BYTE_LIMIT' | 'JSON_INVALID' | 'VALIDATOR_FAILURE' | 'PLUGIN_POLICY' | 'PLUGIN_FAILURE' | 'STREAM_LIMIT' | 'STREAM_INPUT' | 'STREAM_ABORTED';
export interface OutputGuardViolation { code: ViolationCode; severity: Severity; validator: string }
export interface OutputGuardResult {
  allowed: boolean;
  sanitizedOutput: string;
  decision: Decision;
  violations: OutputGuardViolation[];
  auditId: string;
  latencyMs: number;
  hypotheticalDecision?: Decision;
}
export interface AuditEvent extends Omit<OutputGuardResult, 'sanitizedOutput'> {
  timestamp: string;
  requestId?: string;
  mode: Mode;
  fingerprint?: string;
  stream?: StreamSummary['stream'];
}
interface Rule { enabled?: boolean; action?: Action; severity?: Severity; label?: string }
export interface GuardConfig {
  mode?: Mode;
  streaming?: StreamStrategy;
  plugins?: OutputGuardPlugin[];
  maxBytes?: number;
  maxDepth?: number;
  maxViolations?: number;
  rules?: Partial<Record<Code, Rule>>;
  phones?: string[];
  sensitiveLiterals?: string[];
  keywords?: string[];
  url?: UrlPolicy;
  json?: JsonPolicy;
  failMode?: 'BLOCK' | 'AUDIT';
  audit?: { callback: (event: AuditEvent) => unknown; requestId?: string; fingerprintSecret?: string };
}

export class OutputGuardConfigurationError extends Error {
  override name = 'OutputGuardConfigurationError';
}
export class OutputGuardBlockedError extends Error {
  override name = 'OutputGuardBlockedError';
  constructor(readonly result: OutputGuardResult) { super('Output rejected by policy'); }
}

function invalid(): never { throw new OutputGuardConfigurationError('Invalid output guard configuration'); }
function object(value: unknown, keys?: readonly string[]): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  if (keys && Object.keys(value).some(key => !keys.includes(key))) invalid();
}
function option(value: unknown, choices: readonly unknown[]) {
  if (value !== undefined && !choices.includes(value)) invalid();
}
function integer(value: unknown, min: number, max: number) {
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)) invalid();
}
function strings(value: unknown, maxCount = 32) {
  if (value !== undefined && (!Array.isArray(value) || value.length > maxCount ||
      [...value].some(s => typeof s !== 'string' || !s.length || s.length > 256))) invalid();
}
function configure(input: GuardConfig): GuardConfig {
  object(input, ['mode', 'streaming', 'plugins', 'maxBytes', 'maxDepth', 'maxViolations', 'rules', 'phones', 'sensitiveLiterals', 'keywords', 'url', 'json', 'failMode', 'audit']);
  option(input.streaming, ['BUFFERED', 'INCREMENTAL', 'PASSTHROUGH_AUDIT']);
  option(input.mode, ['REDACT', 'BLOCK', 'SHADOW_AUDIT']);
  option(input.failMode, ['BLOCK', 'AUDIT']);
  integer(input.maxBytes, 1, 256 * 1024);
  integer(input.maxDepth, 1, depthLimit);
  integer(input.maxViolations, 1, 100);
  for (const list of [input.phones, input.sensitiveLiterals, input.keywords]) strings(list);
  if (input.rules !== undefined) {
    object(input.rules, Object.keys(labels));
    for (const rule of Object.values(input.rules)) {
      object(rule, ['enabled', 'action', 'severity', 'label']);
      option(rule!.enabled, [true, false]);
      option(rule!.action, ['BLOCK', 'REDACT', 'AUDIT']);
      option(rule!.severity, ['LOW', 'MEDIUM', 'HIGH']);
      if (rule!.label !== undefined && (typeof rule!.label !== 'string' || !/^\[[A-Za-z0-9_ -]{1,64}\]$/.test(rule!.label))) invalid();
    }
  }
  if (input.url !== undefined) {
    object(input.url, ['hosts', 'mediaHosts', 'subdomains', 'protocolRelative', 'entropyThreshold']);
    for (const hosts of [input.url.hosts, input.url.mediaHosts]) {
      strings(hosts);
      if (hosts?.some(host => !hostname(host))) invalid();
    }
    option(input.url.subdomains, [true, false]);
    option(input.url.protocolRelative, [true, false]);
    const threshold = input.url.entropyThreshold;
    if (threshold !== undefined && (typeof threshold !== 'number' || !(threshold > 0 && threshold <= 6))) invalid();
  }
  if (input.json !== undefined) {
    const flags = ['fences', 'prose', 'trailingCommas', 'unquotedKeys', 'singleQuotes', 'controlCharacters', 'pythonLiterals', 'autoClose', 'undefinedAsNull'] as const;
    object(input.json, [...flags, 'required', 'fields']);
    for (const flag of flags) option(input.json[flag], [true, false]);
    strings(input.json.required, 128);
    if (input.json.fields !== undefined) {
      object(input.json.fields);
      strings(Object.keys(input.json.fields), 128);
      for (const rule of Object.values(input.json.fields)) {
        object(rule, ['type', 'allowed', 'maxLength']);
        option(rule.type, ['string', 'number', 'boolean', 'object', 'array', 'null']);
        integer(rule.maxLength, 0, 256 * 1024);
        if (rule.allowed !== undefined && (!Array.isArray(rule.allowed) || rule.allowed.length > 128 ||
            [...rule.allowed].some(v => v !== null && typeof v !== 'boolean' &&
              !(typeof v === 'string' && v.length <= 1024) &&
              !(typeof v === 'number' && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)))))) invalid();
      }
    }
  }
  const { audit, plugins, ...policy } = input;
  const names = new Set<string>();
  if (plugins !== undefined) {
    if (!Array.isArray(plugins) || plugins.length > 16) invalid();
    for (const plugin of plugins) {
      object(plugin, ['name', 'priority', 'timeoutMs', 'failMode', 'validate']);
      if (typeof plugin.name !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(plugin.name) ||
          names.has(plugin.name) || typeof plugin.validate !== 'function') invalid();
      names.add(plugin.name);
      integer(plugin.priority, -1000, 1000);
      integer(plugin.timeoutMs, 1, 5000);
      option(plugin.failMode, ['BLOCK', 'AUDIT']);
    }
  }
  if (audit !== undefined) {
    object(audit, ['callback', 'requestId', 'fingerprintSecret']);
    if (typeof audit.callback !== 'function') invalid();
    if (audit.requestId !== undefined && (typeof audit.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(audit.requestId))) invalid();
    if (audit.fingerprintSecret !== undefined && (typeof audit.fingerprintSecret !== 'string' || !audit.fingerprintSecret.length || audit.fingerprintSecret.length > 4096)) invalid();
  }
  if (input.streaming === 'INCREMENTAL' && (input.mode === 'BLOCK' || input.mode === 'SHADOW_AUDIT' ||
      input.json !== undefined || input.plugins?.length ||
      [input.phones, input.sensitiveLiterals, input.keywords].some(list => list?.some(value => value.includes('\n'))))) invalid();
  if (input.streaming === 'PASSTHROUGH_AUDIT' && (input.mode !== 'SHADOW_AUDIT' || input.json !== undefined || input.plugins?.length)) invalid();
  const config = structuredClone(policy);
  if (config.url?.hosts) config.url.hosts = config.url.hosts.map(hostname);
  if (config.url?.mediaHosts) config.url.mediaHosts = config.url.mediaHosts.map(hostname);
  return { ...config, audit: audit && { ...audit }, plugins: plugins?.map(plugin => ({ ...plugin })).sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)) };
}

export function createOutputGuard(input: GuardConfig = {}) {
  const p = configure(input);
  const mode = p.mode ?? 'REDACT';
  const max = p.maxBytes ?? 256 * 1024;
  const depth = p.maxDepth ?? depthLimit;
  const enabled = (code: Code) => p.rules?.[code]?.enabled !== false;
  const repairJson = (output: string): JsonRepair => {
    if (typeof output !== 'string') throw new TypeError('Expected a string');
    return parseJson(output, p.json ?? {}, max, depth);
  };

  let auditPending = false;
  const fingerprint = (output: string) => p.audit?.fingerprintSecret && createHmac('sha256', p.audit.fingerprintSecret).update(output).digest('hex');
  function auditResult(result: OutputGuardResult, digest?: string, stream?: StreamSummary['stream']): void {
    if (!p.audit || auditPending) return;
    const { sanitizedOutput: _output, ...metadata } = result;
    const event: AuditEvent = { ...metadata, violations: result.violations.map(v => ({ ...v })), mode, timestamp: new Date().toISOString() };
    if (p.audit.requestId !== undefined) event.requestId = p.audit.requestId;
    if (digest !== undefined) event.fingerprint = digest;
    if (stream !== undefined) event.stream = { ...stream };
    try {
      auditPending = true;
      const pending = p.audit.callback(event);
      if (pending && typeof (pending as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(pending).then(
          () => { auditPending = false; },
          () => { auditPending = false; }
        );
      } else auditPending = false;
    } catch { auditPending = false; }
  }
  const fits = (s: string) => s.length <= max && Buffer.byteLength(s) <= max;
  function inspectOutput(output: unknown): { result: OutputGuardResult; hard: boolean } {
    const started = performance.now();
    const violations: OutputGuardViolation[] = [];
    const reported = new Set<ViolationCode>();
    const add = (code: ViolationCode, validator: string, severity: Severity = 'HIGH') => {
      if (violations.length >= (p.maxViolations ?? 100) || reported.has(code)) return;
      reported.add(code);
      violations.push({ code, severity, validator });
    };
    let blocked = false;
    let redacted = false;
    let hard = false;
    let validatorFailed = false;
    let sanitized = '';
    function inspect(text: string, key = false): string {
      const spans: Hit[] = [];
      for (const records of [textHits(text, p), urlHits(text, p, enabled)]) {
        for (const hit of records) {
          if (!enabled(hit.code)) continue;
          const rule = p.rules?.[hit.code];
          const action = rule?.action ?? (hit.code === 'URL_ENTROPY' ? 'AUDIT' : (hit.code === 'EXTERNAL_MEDIA' || mode === 'BLOCK') ? 'BLOCK' : 'REDACT');
          add(hit.code, hit.code.startsWith('URL_') || hit.code === 'EXTERNAL_MEDIA' ? 'url' : 'text',
            rule?.severity ?? (hit.code === 'URL_ENTROPY' ? 'LOW' : 'HIGH'));
          if (action === 'AUDIT') continue;
          if (action === 'BLOCK' || key || hit.unsafe) blocked = true;
          else if (!blocked) {
            if (spans.length >= 8192) { add('BYTE_LIMIT', 'resource'); hard = true; blocked = true; }
            else spans.push(hit);
          }
        }
      }
      if (blocked || !spans.length) return text;
      spans.sort((a, b) => a.start - b.start || b.end - a.end);
      const pieces: string[] = [];
      let previous = 0;
      let cluster: Hit | undefined;
      const emit = (hit: Hit) => {
        pieces.push(text.slice(previous, hit.start), p.rules?.[hit.code]?.label ?? labels[hit.code]);
        previous = hit.end;
      };
      for (const hit of spans) {
        if (cluster && hit.start < cluster.end) cluster.end = Math.max(cluster.end, hit.end);
        else {
          if (cluster) emit(cluster);
          cluster = hit;
        }
      }
      if (cluster) emit(cluster);
      pieces.push(text.slice(previous));
      redacted = true;
      return pieces.join('');
    }
    function structured(value: unknown): unknown {
      if (typeof value === 'string') return inspect(value);
      if (Array.isArray(value)) return value.map(structured);
      if (value && typeof value === 'object') {
        const result: Record<string, unknown> = Object.create(null);
        for (const [key, val] of Object.entries(value)) { inspect(key, true); result[key] = structured(val); }
        return result;
      }
      if (typeof value === 'number') inspect(String(value), true);
      return value;
    }
    try {
      if (typeof output !== 'string') { add('INPUT_TYPE', 'resource'); hard = true; }
      else if (!fits(output)) { add('BYTE_LIMIT', 'resource'); hard = true; }
      else if (p.json) {
        const repair = repairJson(output);
        if (!repair.valid) { add('JSON_INVALID', 'json'); blocked = true; hard = !repair.parsed; }
        else {
          const value = structured(JSON.parse(repair.output));
          if (!validate(value, p.json)) { add('JSON_INVALID', 'json'); blocked = true; }
          sanitized = redacted || repair.repaired ? JSON.stringify(value) : output;
          redacted ||= repair.repaired;
          if (!blocked && !parseJson(sanitized, {}, max, depth).valid) {
            add('JSON_INVALID', 'json');
            blocked = true;
          }
        }
      } else sanitized = inspect(output);
      if (!fits(sanitized)) { add('BYTE_LIMIT', 'resource'); hard = true; }
    } catch {
      validatorFailed = true;
      add('VALIDATOR_FAILURE', 'engine');
      blocked = p.failMode !== 'AUDIT' || blocked;
      sanitized = typeof output === 'string' && fits(output) ? output : '';
    }
    const hypothetical = hard || blocked ? 'BLOCK' : redacted ? 'REDACT' : 'ALLOW';
    const decision = mode === 'SHADOW_AUDIT' && !hard && !validatorFailed ? 'ALLOW' : hypothetical;
    const result: OutputGuardResult = {
      allowed: decision !== 'BLOCK',
      sanitizedOutput: decision === 'BLOCK' ? '' : mode === 'SHADOW_AUDIT' ? output as string : sanitized,
      decision, violations, auditId: randomUUID(), latencyMs: performance.now() - started
    };
    if (mode === 'SHADOW_AUDIT') result.hypotheticalDecision = hypothetical;
    return { result, hard };
  }

  function check(output: unknown): OutputGuardResult {
    if (p.plugins?.length) throw new OutputGuardConfigurationError('Use checkAsync with plugins');
    const { result } = inspectOutput(output);
    auditResult(result, typeof output === 'string' && fits(output) ? fingerprint(output) : undefined);
    return result;
  }
  async function inspectAsync(output: unknown, signal?: AbortSignal): Promise<OutputGuardResult> {
    const started = performance.now();
    const { result, hard } = inspectOutput(output);
    if (!hard && typeof output === 'string') {
      for (const plugin of p.plugins ?? []) {
        if (signal?.aborted) break;
        let code: ViolationCode = 'PLUGIN_POLICY';
        let finding;
        try { finding = await runPlugin(plugin, output, signal); }
        catch {
          code = 'PLUGIN_FAILURE';
          finding = { action: plugin.failMode ?? 'BLOCK', severity: 'HIGH' as const };
        }
        if (!finding) continue;
        if (result.violations.length < (p.maxViolations ?? 100)) {
          result.violations.push({ code, validator: plugin.name, severity: finding.severity ?? 'HIGH' });
        }
        if (finding.action === 'BLOCK') {
          if (mode === 'SHADOW_AUDIT' && code === 'PLUGIN_POLICY') result.hypotheticalDecision = 'BLOCK';
          else {
            result.decision = 'BLOCK';
            result.allowed = false;
            result.sanitizedOutput = '';
            if (mode === 'SHADOW_AUDIT') result.hypotheticalDecision = 'BLOCK';
          }
        }
      }
    }
    result.latencyMs = performance.now() - started;
    return result;
  }
  async function checkAsync(output: unknown): Promise<OutputGuardResult> {
    const result = await inspectAsync(output);
    auditResult(result, typeof output === 'string' && fits(output) ? fingerprint(output) : undefined);
    return result;
  }
  const stream = () => makeStream({
    strategy: p.streaming ?? 'BUFFERED', mode, max, maxViolations: p.maxViolations ?? 100,
    inspect: output => inspectOutput(output).result, inspectAsync, auditResult,
    fingerprintSecret: p.audit?.fingerprintSecret
  });

  return {
    check, checkAsync, repairJson, stream, ...streamMethods(stream),
    async assertSafeAsync(output: unknown): Promise<string> {
      const result = await checkAsync(output);
      if (!result.allowed) throw new OutputGuardBlockedError(result);
      return result.sanitizedOutput;
    },
    assertSafe(output: unknown): string {
      const result = check(output);
      if (!result.allowed) throw new OutputGuardBlockedError(result);
      return result.sanitizedOutput;
    }
  };
}

export function createStreamGuard(config?: GuardConfig) {
  return createOutputGuard(config).stream();
}
