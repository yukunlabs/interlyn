/**
 * An unguessable ID. `crypto.randomUUID()` does not exist in pages without encryption (http://),
 * where the content script runs too.
 */
export const randomId = (): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(16).padStart(8, '0'),
  ).join('');
