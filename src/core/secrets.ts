export interface SecretPattern {
  label: string;
  re: RegExp;
}

export const SECRET_PATTERNS: SecretPattern[] = [
  { label: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { label: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'npm token', re: /\bnpm_[A-Za-z0-9]{20,}\b/ },
  { label: 'PyPI token', re: /\bpypi-[A-Za-z0-9_-]{20,}\b/ },
  { label: 'SendGrid API key', re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: 'Stripe live key', re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'OpenAI/Anthropic-style API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Database URL with credentials', re: /(?:postgres|mysql|mongodb):\/\/[^:\s]+:[^@\s]+@[^\s"']+/i },
  { label: 'JWT token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { label: 'Bearer token', re: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/i },
  { label: 'Basic auth header', re: /Authorization:\s*Basic\s+[A-Za-z0-9+/=]+/i },
  { label: 'Generic secret assignment', re: /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD)\s*[:=]\s*['"]?[A-Za-z0-9_\-./+=]{12,}['"]?/i },
];
