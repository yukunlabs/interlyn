// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { EXTENSION_PUBLIC_KEY } from '../../wxt.config';

/** Runs the check on a made-up file. The real signing key is never read here. */
function check(pem: string) {
  const dir = mkdtempSync(join(tmpdir(), 'interlyn-key-'));
  try {
    const path = join(dir, 'key.pem');
    writeFileSync(path, pem);
    const { status, stderr } = spawnSync(
      process.execPath,
      ['scripts/check-extension-key.ts', path],
      { encoding: 'utf8' },
    );
    return { status, stderr };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

it('does not take the public key, which anyone can copy, for the private one', () => {
  const pem = createPublicKey({
    key: Buffer.from(EXTENSION_PUBLIC_KEY, 'base64'),
    format: 'der',
    type: 'spki',
  }).export({ type: 'spki', format: 'pem' });
  const result = check(pem.toString());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('not a private key');
}, 30_000);

it('refuses the private key of another extension', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const result = check(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('NOT the private key');
}, 30_000);
