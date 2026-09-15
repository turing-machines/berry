// The native comparison serves Node hosts; the loop keeps browsers and other
// engines on the same law. Both answer byte equality, never a prefix relation.
const compare = typeof Buffer === "function" && typeof Buffer.compare === "function" ? Buffer.compare : undefined

export const equalBytes = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.length !== right.length) return false
  if (compare !== undefined) return compare(left, right) === 0
  for (let at = 0; at < left.length; at++) if (left[at] !== right[at]) return false
  return true
}
