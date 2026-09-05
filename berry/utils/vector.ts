/** Normalize in place; the zero vector remains zero. */
export const normalizeVector = (vector: Float32Array): Float32Array => {
  let sum = 0
  for (const value of vector) sum += value * value
  const norm = Math.sqrt(sum) || 1
  for (let at = 0; at < vector.length; at += 1) vector[at] = (vector[at] as number) / norm
  return vector
}

export const dotProduct = (left: Float32Array, right: Float32Array): number => {
  if (left.length !== right.length) throw new Error("vector dimensions differ")
  let value = 0
  for (let at = 0; at < left.length; at += 1) value += left[at]! * right[at]!
  return value
}
