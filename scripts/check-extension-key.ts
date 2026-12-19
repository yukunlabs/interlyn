/**
 * Checks that the extension signing key — kept OUTSIDE the repo — still exists and is the
 * private half of the public `key` pinned in wxt.config.ts.
 *
 *   pnpm check-key [path-to-pem]
 *
 * Prints only the derived extension ID and fingerprints; never the key itself.
 */
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { EXTENSION_PUBLIC_KEY } from '../wxt.config.ts';

export const DEFAULT_KEY_PATH = join(homedir(), '.config/interlyn/interlyn-extension-key.pem');
const EXPECTED_ID = 'fdkcigajpggjdijmpmfambcgfkdhjpkh';

/** Chrome's rule: SHA-256 of the DER public key, first 32 hex chars, 0-f mapped to a-p. */
function extensionIdOf(publicKeyDer: Buffer): string {
  return createHash('sha256')
    .update(publicKeyDer)
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16)));
}

const argv = process.argv.slice(2).filter((a) => a !== '--');
const keyPath = argv[0] ?? DEFAULT_KEY_PATH;

const manifestDer = Buffer.from(EXTENSION_PUBLIC_KEY, 'base64');
const manifestId = extensionIdOf(manifestDer);
console.log(`manifest key → extension ID ${manifestId}`);
if (manifestId !== EXPECTED_ID) {
  console.error(`✖ wxt.config.ts key no longer yields ${EXPECTED_ID}. The extension ID changed!`);
  process.exit(1);
}

let pem: string;
try {
  pem = await readFile(keyPath, 'utf8');
} catch {
  console.error(`✖ private key not found at ${keyPath}`);
  console.error('  Restore the signing key from your private backup.');
  process.exit(1);
}

let pemDer: Buffer;
try {
  // createPublicKey alone would also accept a public key, which is in every copy of the extension.
  pemDer = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'der' });
} catch {
  console.error(`✖ ${keyPath} is not a private key`);
  process.exit(1);
}
if (!pemDer.equals(manifestDer)) {
  console.error(
    `✖ ${keyPath} is NOT the private key for the manifest key (ID ${extensionIdOf(pemDer)}).`,
  );
  process.exit(1);
}

const info = await stat(keyPath);
const mode = (info.mode & 0o777).toString(8);
console.log(`✔ ${keyPath} matches (ID ${manifestId})`);
console.log(`  public key sha256: ${createHash('sha256').update(pemDer).digest('hex')}`);
console.log(`  file sha256:       ${createHash('sha256').update(pem).digest('hex')}`);
console.log(`  permissions:       ${mode}${mode === '600' ? '' : '  (expected 600)'}`);
