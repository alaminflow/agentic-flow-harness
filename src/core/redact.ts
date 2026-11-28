import { SECRET_PATTERNS } from './secrets.js';

const SENSITIVE_KEY_PATTERN = /(api[-_]?key|token|secret|password|passwd|auth|credential)/i;

/** Masks common API tokens and credentials in strings. */
export function redactSecrets(input: string): string {
  let out = input;
  for (const { re } of SECRET_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    out = out.replace(new RegExp(re.source, flags), '[REDACTED]');
  }
  return out;
}

/** Recursively redacts sensitive object keys and string secret patterns. */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redactValue(v, seen);
  }
  return out;
}
