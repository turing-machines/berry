/** One inclusive byte range. Unsupported range syntax receives the full representation. */
export function byteRange(value: string | undefined, length: number): { start: number; end: number } | "unsatisfiable" | undefined {
  if (value === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim())
  if (!match || (!match[1] && !match[2])) return undefined
  const first = match[1] ? Number(match[1]) : undefined
  const last = match[2] ? Number(match[2]) : undefined
  if ((first !== undefined && !Number.isSafeInteger(first)) || (last !== undefined && !Number.isSafeInteger(last))) return undefined
  if (length === 0 || (first === undefined && last === 0) || (first !== undefined && (first >= length || (last !== undefined && last < first)))) return "unsatisfiable"
  return { start: first ?? Math.max(0, length - last!), end: first === undefined ? length - 1 : Math.min(last ?? length - 1, length - 1) }
}
