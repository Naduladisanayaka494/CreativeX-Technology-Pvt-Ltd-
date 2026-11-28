import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function collectFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe('Client Secret Isolation & Dependency Policy Checks', () => {
  it('never references server-only secrets in frontend src/ or VITE_* env files', () => {
    const forbiddenClientTokens = [
      'META_APP_SECRET',
      'META_VERIFY_TOKEN',
      'SUPABASE_SERVICE_ROLE_KEY',
      'TOKEN_ENCRYPTION_KEY',
      'VITE_META_APP_SECRET',
      'VITE_META_VERIFY_TOKEN',
      'VITE_SUPABASE_SERVICE_ROLE_KEY',
    ];

    const srcFiles = collectFiles(resolve(process.cwd(), 'src'));
    for (const file of srcFiles) {
      // SecurityWebhookView mentions secret names purely in descriptive docs text, so verify no import.meta.env references
      const content = readFileSync(file, 'utf8');
      for (const secret of forbiddenClientTokens) {
        expect(content).not.toContain(`import.meta.env.${secret}`);
        expect(content).not.toContain(`import.meta.env.VITE_${secret}`);
      }
      expect(content).not.toMatch(/localStorage\.setItem\([^)]*token/i);
    }

    const envExample = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
    const envLines = envExample
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));

    for (const line of envLines) {
      expect(line).not.toMatch(/APP_SECRET|VERIFY_TOKEN|SERVICE_ROLE|ENCRYPTION_KEY/i);
    }
  });

  it('never includes unofficial WhatsApp scraping or QR libraries in package.json', () => {
    const pkg = readFileSync(resolve(process.cwd(), 'package.json'), 'utf8');
    expect(pkg).not.toContain('whatsapp-web.js');
    expect(pkg).not.toContain('baileys');
    expect(pkg).not.toContain('venom-bot');
  });
});
