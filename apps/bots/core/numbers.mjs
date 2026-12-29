// Short numbers in the bots' text. Ulquiorra, 29 Dec 2026: "numerical value of thousand and million should be well
// represented nothing like $1000k".
const NEXT = { K: 'M', M: 'B', B: 'T' };
/** A short number that rounding left at 1000 of its unit, in the next unit: $1000K is $1M, $1000.0K is $1.00M. */
export const carryUnit = text => String(text).replace(/(?<![\d.,])1000(\.0+)?([KMB])/g, (_, zeros, unit) => `1${zeros ? '.00' : ''}${NEXT[unit]}`);
