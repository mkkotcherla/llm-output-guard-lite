import { domainToASCII } from 'node:url';

export const labels = {
  EMAIL: '[REDACTED_EMAIL]', SSN: '[REDACTED_SSN]', CARD: '[REDACTED_CARD]',
  PHONE: '[REDACTED_PHONE]', OPENAI_KEY: '[REDACTED_SECRET]', GITHUB_TOKEN: '[REDACTED_SECRET]',
  AWS_KEY: '[REDACTED_SECRET]', SLACK_TOKEN: '[REDACTED_SECRET]', JWT: '[REDACTED_SECRET]',
  BEARER: '[REDACTED_SECRET]', SENSITIVE_LITERAL: '[REDACTED_SECRET]',
  KEYWORD: '[REDACTED_KEYWORD]', EXTERNAL_MEDIA: '[BLOCKED_EXTERNAL_MEDIA]',
  URL_POLICY: '[BLOCKED_LINK]', URL_SENSITIVE: '[BLOCKED_LINK]', URL_ENTROPY: '[BLOCKED_LINK]'
} as const;
export type Code = keyof typeof labels;
export interface Hit { code: Code; start: number; end: number; unsafe?: boolean }
export interface UrlPolicy {
  hosts?: string[];
  mediaHosts?: string[];
  subdomains?: boolean;
  protocolRelative?: boolean;
  entropyThreshold?: number;
}
interface TextPolicy {
  phones?: readonly string[];
  sensitiveLiterals?: readonly string[];
  keywords?: readonly string[];
}

const patterns: [Code, RegExp][] = [
  ['SSN', /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g],
  ['CARD', /(?<!\d)\d(?:[ -]?\d){12,18}(?![ -]?\d)/g],
  ['OPENAI_KEY', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g],
  ['GITHUB_TOKEN', /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g],
  ['AWS_KEY', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['SLACK_TOKEN', /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g],
  ['BEARER', /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}/gi]
];
function luhn(text: string): boolean {
  const digits = text.replace(/[^0-9]/g, '');
  if (/^(\d)\1+$/.test(digits)) return false;
  let total = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    const n = Number(digits[i]) * ((digits.length - i) % 2 ? 1 : 2);
    total += n > 9 ? n - 9 : n;
  }
  return total % 10 === 0;
}

const emailLocal = /[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]/i;

export function* textHits(text: string, p: TextPolicy): Generator<Hit> {
  const domain = /[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){0,5}\.[A-Z]{2,63}\b/iy;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    domain.lastIndex = at + 1;
    if (!domain.test(text)) continue;
    let start = at;
    while (start > 0 && emailLocal.test(text[start - 1]!)) start--;
    if (start < at) yield { code: 'EMAIL', start, end: domain.lastIndex };
  }
  for (const [code, pattern] of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (code === 'CARD' && !luhn(match[0])) continue;
      yield { code, start: match.index!, end: match.index! + match[0].length };
    }
  }
  const literals = [['PHONE', p.phones], ['SENSITIVE_LITERAL', p.sensitiveLiterals], ['KEYWORD', p.keywords]] as const;
  for (const [code, entries] of literals) {
    for (const literal of entries ?? []) {
      let start = text.indexOf(literal);
      while (start !== -1) {
        yield { code, start, end: start + literal.length };
        start = text.indexOf(literal, start + 1);
      }
    }
  }
}

export function hostname(input: string): string {
  const domain = domainToASCII(input.toLowerCase()).replace(/\.$/, '');
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(domain) &&
    !/[:/?#@%\\\s]/.test(input) && domain.length <= 253 && !domain.endsWith('.') ? domain : '';
}

const candidateLimit = 2048;
const starts = /!?\[|<(?:img|iframe)\b|\bhttps?:\/\//gi;
const candidate = /^(?:(!?)\[[^\]\r\n]*\]\(([^\s()]+)(?:[ \t]+"[^"\r\n]*")?\)|(!?)\[[^\]\r\n]*\]\[([^\]\r\n]*)\]|\[[^\]\r\n]+\]:[ \t]*([^\s]+)|<(img|iframe)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|(https?:\/\/[^\s<>"'\]\)]+))/i;
const attrs = /\s(src(?:set)?)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) { const p = n / s.length; h -= p * Math.log2(p); }
  return h;
}

function hasSensitiveHit(text: string, p: TextPolicy, enabled: (code: Code) => boolean): boolean {
  for (const hit of textHits(text, p)) if (enabled(hit.code) && hit.code !== 'KEYWORD') return true;
  return false;
}

export function* urlHits(text: string, p: TextPolicy & { url?: UrlPolicy }, enabled: (code: Code) => boolean): Generator<Hit> {
  let next = 0;
  for (const start of text.matchAll(starts)) {
    const index = start.index!;
    if (index < next) continue;
    const prefix = start[0];
    const slice = text.slice(index, index + candidateLimit + 1);
    const m = candidate.exec(slice);
    const image = prefix === '![' || prefix.startsWith('<');
    if (!m || m[0].length > candidateLimit) {
      if (image || /^https?:/i.test(prefix) || /^\[[^\]\r\n]*\](?:\(|\[|:)/.test(slice)) {
        yield { code: image ? 'EXTERNAL_MEDIA' : 'URL_POLICY', start: index, end: index + slice.length, unsafe: true };
      }
      continue;
    }
    next = index + m[0].length;
    const base = { start: index, end: next };
    const media = Boolean(m[1] || m[3] || m[6]);
    if (m[4] !== undefined) {
      yield { ...base, code: media ? 'EXTERNAL_MEDIA' : 'URL_POLICY' };
      continue;
    }
    const urls = [m[2] ?? m[5] ?? m[7]].filter((v): v is string => v !== undefined);
    if (m[6]) {
      for (const a of m[0].matchAll(attrs)) {
        const value = (a[2] ?? a[3] ?? a[4])!;
        if (a[1]!.toLowerCase() === 'srcset') {
          if (/\bdata:/i.test(value)) { urls.push(value); continue; }
          for (const entry of value.split(',')) urls.push(entry.trim().split(/\s+/)[0]!);
        } else urls.push(value);
      }
      if (!urls.length || /&/.test(m[0])) {
        yield { ...base, code: 'EXTERNAL_MEDIA' };
        continue;
      }
    }
    for (const raw of urls) {
      const reject = () => ({ ...base, code: media ? 'EXTERNAL_MEDIA' as const : 'URL_POLICY' as const });
      let url: URL;
      if (/[\\\s\u0000-\u001f\u007f]/.test(raw) || /%(?![0-9a-f]{2})/i.test(raw)) { yield reject(); continue; }
      const relative = raw.startsWith('/') && !raw.startsWith('//') && !media;
      const absolute = relative ? 'https://relative.invalid' + raw : raw.startsWith('//') && p.url?.protocolRelative ? 'https:' + raw : raw;
      const authority = /^https?:\/\/([^/?#]+)/i.exec(absolute)?.[1];
      if (!authority || /[@%]/.test(authority)) { yield reject(); continue; }
      try { url = new URL(absolute); } catch { yield reject(); continue; }
      const host = hostname(url.hostname);
      const list = media ? p.url?.mediaHosts ?? [] : p.url?.hosts;
      if (!host || url.username || url.password || (!relative && list && !list.some(entry =>
        host === entry || (p.url?.subdomains === true && host.endsWith('.' + entry))))) yield reject();
      let decoded = url.pathname + url.search + url.hash;
      for (let pass = 0; pass <= 2; pass++) {
        if (hasSensitiveHit(decoded, p, enabled)) {
          yield { ...base, code: 'URL_SENSITIVE' };
          break;
        }
        if (pass === 2) break;
        try {
          const value = decodeURIComponent(decoded.replace(/\+/g, ' '));
          if (value === decoded) break;
          decoded = value;
        } catch { break; }
      }
      if (p.url?.entropyThreshold !== undefined &&
          (decoded.match(/[A-Za-z0-9_+=-]{24,}/g) ?? []).some(part => entropy(part) >= p.url!.entropyThreshold!)) {
        yield { ...base, code: 'URL_ENTROPY' };
      }
    }
  }
}
