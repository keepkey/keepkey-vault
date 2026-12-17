import { wordlists } from 'bip39'

// Use the package API so Bun and the library share the same wordlist instance.
const words = new Set(wordlists.english)

/** Refuse even a partial recovery sentence pasted with punctuation or line breaks. */
export function containsRecoveryWords(note: string): boolean {
  let consecutive = 0
  for (const token of note
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []) {
    consecutive = words.has(token) ? consecutive + 1 : 0
    if (consecutive >= 3) return true
  }
  return false
}
