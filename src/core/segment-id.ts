/**
 * A job's wire IDs use the normalized source hash and an increasing occurrence number. A
 * remounted segment gets a fresh request ID, so late results cannot overwrite its replacement.
 * Reading locations and split-view correspondence are resolved by the page adapter.
 */

/** cyrb53: fast, well-distributed 53-bit non-cryptographic string hash (public domain). */
export function cyrb53(input: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Fingerprint of serialized source text. Persistent cache keys also include translation settings. */
export function sourceKey(source: string): string {
  return cyrb53(source).toString(16).padStart(14, '0');
}

/** Hands out `key#n` IDs; `n` counts earlier occurrences of the same text on this page. */
export function createSegmentIdAllocator() {
  const counts = new Map<string, number>();
  return {
    next(source: string): string {
      const key = sourceKey(source);
      const n = counts.get(key) ?? 0;
      counts.set(key, n + 1);
      return `${key}#${n}`;
    },
  };
}
