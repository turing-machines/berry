export const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0

/** Exact Levenshtein distance through maximum; any larger result means outside it. */
export const boundedEditDistance = (left: string, right: string, maximum: number): number => {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i++) {
    const next = [i]
    let minimum = i
    for (let j = 1; j <= right.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1))
      minimum = Math.min(minimum, next[j]!)
    }
    if (minimum > maximum) return minimum
    row = next
  }
  return row[right.length]!
}
