/** Splits a sentence at its long decimals, so a card can show a short number
 *  and keep the exact one at hand. Cut, never rounded: a rounded number could
 *  read as more than what is signed. The caller marks a cut with an ellipsis. */
export function splitAmounts(text: string): Array<string | { short: string; exact: string }> {
  return text.split(/(\d[\d,]*\.\d{7,})/).map((part, i) => {
    if (i % 2 === 0) return part
    const [whole, fraction] = part.split('.') as [string, string]
    // Five digits that say something: after the leading zeros when nothing comes before the point.
    const keep = /^0+$/.test(whole) ? /^0*/.exec(fraction)![0].length + 5 : 5
    return fraction.length <= keep + 1 ? part : { short: `${whole}.${fraction.slice(0, keep)}`, exact: part }
  }).filter((part) => part !== '')
}
