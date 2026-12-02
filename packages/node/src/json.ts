export interface JsonPolicy {
  fences?: boolean;
  prose?: boolean;
  trailingCommas?: boolean;
  unquotedKeys?: boolean;
  singleQuotes?: boolean;
  controlCharacters?: boolean;
  pythonLiterals?: boolean;
  autoClose?: boolean;
  undefinedAsNull?: boolean;
  required?: string[];
  fields?: Record<string, { type?: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null'; allowed?: (string | number | boolean | null)[]; maxLength?: number }>;
}
export interface JsonRepair {
  output: string;
  repaired: boolean;
  operations: string[];
  lossy: boolean;
  truncated: boolean;
  parsed: boolean;
  valid: boolean;
}
export const depthLimit = 32;
export const itemLimit = 8192;

export function validate(value: unknown, p: JsonPolicy): boolean {
  if (Array.isArray(value)) return !p.required?.length && !Object.keys(p.fields ?? {}).length;
  if (value === null || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;
  if (p.required?.some(key => !Object.hasOwn(object, key))) return false;
  for (const [key, rule] of Object.entries(p.fields ?? {})) {
    if (!Object.hasOwn(object, key)) continue;
    const v = object[key];
    const type = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    if (rule.type && rule.type !== type) return false;
    if (rule.allowed && !rule.allowed.some(candidate => candidate === v)) return false;
    if (rule.maxLength !== undefined &&
        (typeof v === 'string' ? Array.from(v).length : Array.isArray(v) ? v.length : Infinity) > rule.maxLength) return false;
  }
  return true;
}

export function parseJson(text: string, policy: JsonPolicy, maxBytes: number, maxDepth: number): JsonRepair {
  const operations = new Set<string>();
  let truncated = false;
  let parsed = false;
  let lossy = false;
  const result = (output = '', valid = false): JsonRepair => ({
    output, repaired: operations.size > 0, operations: [...operations], lossy, truncated, parsed, valid
  });
  const reject = (): never => { throw new Error('Invalid JSON'); };
  if (text.length > maxBytes || Buffer.byteLength(text) > maxBytes) return result();
  try {
    let source = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
    const fence = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n\x60{3}$/i.exec(source);
    if (fence && policy.fences) {
      source = fence[1]!.trim();
      operations.add('FENCE');
    }
    let index = 0;
    let count = 0;
    const tokens: string[] = [];
    const peek = () => source[index] ?? '';
    const space = () => { while (/[ \t\r\n]/.test(peek())) index++; };
    function string(): string {
      const quote = source[index++]!;
      if (quote === "'") operations.add('SINGLE_QUOTES');
      const parts = ['"'];
      while (index < source.length) {
        const c = source[index++]!;
        if (c === quote) {
          parts.push('"');
          return JSON.parse(parts.join('')) as string;
        }
        if (c === '\\') {
          const next = source[index++] ?? reject();
          parts.push(quote === "'" && next === "'" ? "'" : '\\' + next);
        } else if (c.charCodeAt(0) < 32) {
          if (!policy.controlCharacters) reject();
          operations.add('CONTROL_CHARACTER');
          parts.push(JSON.stringify(c).slice(1, -1));
        } else parts.push(c === '"' ? '\\"' : c);
      }
      truncated = true;
      return reject();
    }
    function word(): string {
      const start = index;
      while (/[a-zA-Z0-9_$+.-]/.test(peek())) index++;
      if (start === index) reject();
      return source.slice(start, index);
    }
    function value(depth: number): void {
      space();
      const c = peek();
      if (c === '{' || c === '[') {
        if (depth > maxDepth) reject();
        index++;
        tokens.push(c);
        const object = c === '{';
        const close = object ? '}' : ']';
        const keys = new Set<string>();
        space();
        if (peek() !== close && peek()) {
          for (;;) {
            if (++count > itemLimit) reject();
            if (object) {
              const quoted = peek() === '"' || (peek() === "'" && policy.singleQuotes);
              const key = quoted ? string() : policy.unquotedKeys ? word() : reject();
              if (!quoted) {
                if (!/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) reject();
                operations.add('UNQUOTED_KEY');
              }
              if (keys.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) reject();
              keys.add(key);
              tokens.push(JSON.stringify(key), ':');
              space();
              if (source[index++] !== ':') reject();
            }
            value(depth + 1);
            space();
            if (peek() !== ',') break;
            index++;
            space();
            if (peek() === close) {
              if (!policy.trailingCommas) reject();
              operations.add('TRAILING_COMMA');
              break;
            }
            tokens.push(',');
          }
        }
        if (peek() === close) index++;
        else if (!peek()) {
          truncated = true;
          if (!policy.autoClose || depth > 8 || tokens.at(-1) === c) reject();
          lossy = true;
          operations.add('AUTO_CLOSE');
        } else reject();
        tokens.push(close);
      } else if (c === '"' || (c === "'" && policy.singleQuotes)) {
        tokens.push(JSON.stringify(string()));
      } else {
        if (!c) truncated = true;
        const literal = word();
        const replacements = new Map([['True', 'true'], ['False', 'false'], ['None', 'null']]);
        if (policy.pythonLiterals && replacements.has(literal)) {
          operations.add('PYTHON_LITERAL');
          tokens.push(replacements.get(literal)!);
        } else if (policy.undefinedAsNull && literal === 'undefined') {
          lossy = true;
          operations.add('UNDEFINED_AS_NULL');
          tokens.push('null');
        } else {
          if (!['true', 'false', 'null'].includes(literal)) {
            if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(literal)) reject();
            const n = Number(literal);
            if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) reject();
            if (n === 0 && /[1-9]/.test(literal.split(/[eE]/)[0]!)) reject();
          }
          tokens.push(literal);
        }
      }
    }
    if (policy.prose) {
      index = source.search(/[\[\]{}]/);
      if (index < 0) reject();
      if (index) operations.add('PROSE');
    }
    if (peek() !== '{' && peek() !== '[') reject();
    value(1);
    space();
    if (index < source.length) {
      if (!policy.prose || /[\[\]{}]/.test(source.slice(index))) reject();
      operations.add('PROSE');
    }
    const output = tokens.join('');
    if (Buffer.byteLength(output) > maxBytes) reject();
    const data: unknown = JSON.parse(output);
    parsed = true;
    return result(output, validate(data, policy));
  } catch {
    return result();
  }
}
