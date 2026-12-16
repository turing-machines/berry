function storageName(maxLength: number) {
  return {type: 'string', minLength: 1, maxLength,
    description: `1–${maxLength} UTF-8 bytes. NUL is invalid.`} as const
}

export const nameSchema = storageName(512)
// Execution frames and message recipients append thread, call and port paths
// to a complete session name. They must fit even at the session's byte limit.
export const addressSchema = storageName(1024)

function bounded(value: unknown, schema: typeof nameSchema): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || !value.isWellFormed() || Buffer.byteLength(value) > schema.maxLength)
    throw new Error('Invalid storage name. ' + schema.description)
  return value
}

export function name(value: unknown): string {return bounded(value, nameSchema)}
export function address(value: unknown): string {return bounded(value, addressSchema)}

// Stored text indexes compare UTF-8 bytes. Resident pages and their cursors
// must use the same order when multiple names share a timestamp.
const surrogate = /[\uD800-\uDFFF]/
export function compareNames(a: string, b: string): number {
  // Outside surrogate pairs UTF-16 and UTF-8 have the same lexical order.
  if (!surrogate.test(a) && !surrogate.test(b)) return compareOrdinal(a, b)
  // UTF-8 orders scalar values by code point, including in browser clients.
  for (let i = 0; i < a.length && i < b.length;) {
    const left = a.codePointAt(i)!, right = b.codePointAt(i)!
    if (left !== right) return left - right
    i += left > 0xffff ? 2 : 1
  }
  return a.length - b.length
}

export function compareOrdinal(a: string, b: string): number {return a < b ? -1 : a > b ? 1 : 0}
