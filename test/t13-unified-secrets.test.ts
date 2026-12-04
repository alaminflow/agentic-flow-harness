import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets } from '../src/core/redact.js';
import { scanChangesForSecrets } from '../src/core/workspace-manager.js';

describe('T13: Unified secret patterns', () => {
  it('detects and redacts the same secret corpus in both redactSecrets and scanChangesForSecrets', () => {
    const corpus: Array<{ label: string; sample: string }> = [
      { label: 'GitHub token', sample: 'github_pat_1234567890abcdefghijklmnop' },
      { label: 'GitHub token', sample: 'gho_1234567890abcdefghijklmnop' },
      { label: 'npm token', sample: 'npm_1234567890abcdefghijklmnop' },
      { label: 'PyPI token', sample: 'pypi-1234567890abcdefghijklmnop' },
      { label: 'SendGrid API key', sample: 'SG.1234567890abcdef.1234567890abcdef' },
      { label: 'Generic secret assignment', sample: 'API_KEY=super_secret_value_123456' },
      { label: 'GitLab token', sample: 'glpat-1234567890abcdefghij' },
      { label: 'Slack token', sample: 'xoxb-123456789012-abcdefghij' },
      { label: 'Stripe live key', sample: 'sk_live_1234567890abcdef1234' },
      { label: 'Google API key', sample: 'AIzaSyDummyKey1234567890abcdef12345678' },
      { label: 'OpenAI/Anthropic-style API key', sample: 'sk-ant-1234567890abcdefghijklmnop' },
      { label: 'AWS Access Key ID', sample: 'AKIAIOSFODNN7EXAMPLE' },
      { label: 'Database URL with credentials', sample: 'postgres://admin:s3cr3tPass@db.example.com:5432/prod' },
      { label: 'JWT token', sample: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U' },
      { label: 'Basic auth header', sample: 'Authorization: Basic dXNlcjpwYXNzd29yZA==' },
    ];

    for (const { label, sample } of corpus) {
      const redacted = redactSecrets(`token=${sample}`);
      assert.ok(redacted.includes('[REDACTED]'), `redactSecrets failed to redact ${label}`);
      assert.equal(redacted.includes(sample), false, `redactSecrets left ${label} unmasked`);

      const findings = scanChangesForSecrets(['src/config.ts'], `+const v = "${sample}";`);
      assert.ok(findings.includes(label), `scanChangesForSecrets failed to flag ${label}: got ${findings.join(', ')}`);
    }
  });

  it('detects secrets embedded in binary files during land scan (H4)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afh-t13-bin-'));
    try {
      const binFile = 'blob.bin';
      const payload = Buffer.concat([
        Buffer.from([0x00, 0x01, 0x02, 0x00]),
        Buffer.from('gho_1234567890abcdefghijklmnop', 'utf8'),
        Buffer.from([0x00, 0xff]),
      ]);
      fs.writeFileSync(path.join(tmpDir, binFile), payload);
      const findings = scanChangesForSecrets(
        [binFile],
        `Binary files a/${binFile} and b/${binFile} differ\n`,
        tmpDir
      );
      assert.ok(findings.some((f) => f.includes('GitHub token')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
 it('does not flag placeholder credentials in test fixtures but still catches real tokens (false-positive regression)', () => {
    const patch = [
      '+++ b/test/auth.test.ts',
      "+  const input = { email: 'a@b.co', password: 'strong-password-123' };",
      '+++ b/src/config.ts',
      '+const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";',
    ].join('\n');
    const findings = scanChangesForSecrets(['test/auth.test.ts', 'src/config.ts'], patch);
    assert.ok(!findings.includes('Generic secret assignment'), 'fixture password must not block landing');
    assert.ok(findings.some((f) => f.includes('GitHub token')), 'real token still flagged');

    const placeholder = scanChangesForSecrets(
      ['src/demo.ts'],
      '+++ b/src/demo.ts\n+const password = "example-password-123";'
    );
    assert.equal(placeholder.includes('Generic secret assignment'), false);

    const real = scanChangesForSecrets(
      ['src/config.ts'],
      '+++ b/src/config.ts\n+const API_KEY = "s3cr3t-pr0d-value-0987";'
    );
    assert.ok(real.includes('Generic secret assignment'));

    const constantRef = scanChangesForSecrets(
      ['lib/db.ts'],
      '+++ b/lib/db.ts\n+  password: DEFAULT_ADMIN_PASSWORD,'
    );
    assert.equal(constantRef.includes('Generic secret assignment'), false, 'constant reference is not a secret');

    const propRef = scanChangesForSecrets(
      ['public/app.js'],
      '+++ b/public/app.js\n+  password: values.password,\n+  apiKey: form.api_key,'
    );
    assert.equal(propRef.includes('Generic secret assignment'), false, 'unquoted dotted property reference is not a secret');

    const quotedDottedLiteral = scanChangesForSecrets(
      ['src/config.ts'],
      '+++ b/src/config.ts\n+  password: "values.password",'
    );
    assert.ok(quotedDottedLiteral.includes('Generic secret assignment'), 'quoted literal must still be flagged');
  });
});
