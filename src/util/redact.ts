import { secretValues } from './env.js';

export interface SecretPattern {
  name: string;
  regex: RegExp;
  /** What a match is replaced with. `$1` keeps a captured label so the surrounding text stays readable. */
  replacement?: string;
}

/** High-confidence credential shapes. Kept short on purpose to limit false positives. */
export const SECRET_PATTERNS: SecretPattern[] = [
  { name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'GitHub token', regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'GitHub fine-grained token', regex: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g },
  { name: 'Anthropic API key', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'OpenAI-style API key', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { name: 'Slack token', regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'Stripe live key', regex: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g },
  { name: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // The whole block goes, not just its first line. An unterminated block is cut to the end of the text.
  { name: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: 'JSON Web Token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    name: 'Credential assignment',
    regex: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'][^"'\s]{12,}["']/gi,
  },
];

/**
 * Shapes that are redacted from stored text but not reported as findings in a
 * diff: they are common enough in ordinary code and fixtures that flagging
 * every one would bury the real findings.
 */
const REDACT_ONLY: SecretPattern[] = [
  { name: 'Password in a URL', regex: /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'<>]*):[^\s/@"'<>]{3,}@/gi, replacement: '$1:[REDACTED]@' },
  { name: 'Bearer token', regex: /\b(Bearer)\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/g, replacement: '$1 [REDACTED]' },
  {
    name: 'AWS secret key',
    regex: /\b(aws_?secret_?access_?key|secret_?access_?key)\b(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{40}\b/gi,
    replacement: '$1$2[REDACTED]',
  },
  {
    // KEY=value and "key: value" as they appear in env files, logs and query strings. A value has to
    // contain a digit and end cleanly, which keeps ordinary code such as `token = getToken()` readable.
    name: 'Unquoted credential assignment',
    regex:
      /\b((?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)(?:[_-][A-Za-z0-9]+)*)(=|: ?)(?=[A-Za-z+/_.~%-]*\d)[A-Za-z0-9+/_.~%-]{8,}(?![\w([.])/gi,
    replacement: '$1$2[REDACTED]',
  },
];

let knownValues: string[] | undefined;

/**
 * Literal values of the credential-named variables in this process, read once.
 * They are redacted wherever they appear, whatever they look like, because a
 * check or an agent may print them. The values themselves are never logged.
 */
function environmentValues(): string[] {
  knownValues ??= secretValues(process.env);
  return knownValues;
}

/** Re-read the environment. Only needed when it changes after start-up, which in practice means tests. */
export function refreshRedactedValues(): void {
  knownValues = undefined;
}

export function findSecrets(text: string): string[] {
  const found: string[] = [];
  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(text)) found.push(name);
  }
  return found;
}

/** Replace anything that looks like a credential before text is stored or shown. */
export function redact(text: string): string {
  let result = text;
  for (const value of environmentValues()) {
    if (result.includes(value)) result = result.split(value).join('[REDACTED]');
  }
  for (const { regex, replacement } of [...SECRET_PATTERNS, ...REDACT_ONLY]) {
    regex.lastIndex = 0;
    result = result.replace(regex, replacement ?? '[REDACTED]');
  }
  return result;
}

/**
 * Make text from an agent or a repository safe to show on one line of a
 * terminal or report: terminal escape sequences and control characters are
 * removed and all whitespace, including line breaks, becomes single spaces.
 */
export function plainLine(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are what is being removed.
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are what is being removed.
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is being removed.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}
