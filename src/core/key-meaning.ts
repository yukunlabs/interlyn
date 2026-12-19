/**
 * Apart from the entry's schema, so that the script on every page, which only shows entries, does
 * not carry the schema library.
 */

/**
 * Whether a meaning is one to learn (shown bold). Entries from before `key` existed: the first
 * meaning of each part of speech, as meanings are listed most common first.
 */
export function isKeyMeaning(
  sense: { key?: readonly number[] | undefined },
  index: number,
): boolean {
  return sense.key ? sense.key.includes(index) : index === 0;
}
