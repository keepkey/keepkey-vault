import english from 'bip39/src/wordlists/english.json'

const words = new Set(english)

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
