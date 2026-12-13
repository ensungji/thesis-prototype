// mobile/lib/word-list.ts
// The activity word-list parser and its short previews. No imports, so it's
// unit-tested directly (tests/word-list.test.mjs). lib/activities.ts
// re-exports everything here.

/** activity_words.word: A-Z only, 1-40 letters. */
export const ACTIVITY_WORD_MAX_LETTERS = 40;

export type DroppedWord = { text: string; reason: string };
export type ParsedWords = { words: string[]; dropped: DroppedWord[] };

/**
 * Turns typed / pasted text into activity words.
 * Words are separated by commas, spaces or new lines, and uppercased.
 * Dropped (and listed, so the admin sees why):
 *   - anything with a character that isn't a letter A-Z ("don't", "café", "3")
 *   - words longer than 40 letters
 *   - repeats, within the text or of a word already in the activity
 */
export function parseWordList(text: string, existing: string[] = []): ParsedWords {
  const seen = new Set(existing.map((w) => w.toUpperCase()));
  const words: string[] = [];
  const dropped: DroppedWord[] = [];
  for (const token of text.split(/[\s,]+/)) {
    if (!token) continue;
    const word = token.toUpperCase();
    if (!/^[A-Z]+$/.test(word)) {
      dropped.push({ text: token, reason: "not A–Z letters only" });
    } else if (word.length > ACTIVITY_WORD_MAX_LETTERS) {
      dropped.push({ text: token, reason: `longer than ${ACTIVITY_WORD_MAX_LETTERS} letters` });
    } else if (seen.has(word)) {
      dropped.push({ text: token, reason: "already in the list" });
    } else {
      seen.add(word);
      words.push(word);
    }
  }
  return { words, dropped };
}

/** How many items a preview names before "and N more". */
export const PREVIEW_MAX = 10;

/**
 * "CAT, DOG, SUN" or, past `max` items, "CAT, DOG, … and 90 more".
 * Keeps a 100-word paste preview to two or three lines.
 */
export function previewList(items: string[], max: number = PREVIEW_MAX): string {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, max).join(", ")} … and ${items.length - max} more`;
}

/** "don't (not A–Z letters only), CAT (already in the list)", shortened past `max`. */
export function describeDropped(dropped: DroppedWord[], max: number = PREVIEW_MAX): string {
  return previewList(
    dropped.map((d) => `${d.text} (${d.reason})`),
    max
  );
}
