export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })

export const isJsonObject = (value: unknown): value is { readonly [key: string]: Json } => typeof value === "object" && value !== null && !Array.isArray(value)

// An unpaired surrogate has no UTF-8 spelling, so it could never be read back byte for byte.
const scalar = (value: string): string => {
  if (!value.isWellFormed()) throw new Error("a string contains an unpaired surrogate")
  return JSON.stringify(value)
}

/** The one spelling of a JSON value (RFC 8785): keys sorted by UTF-16 code units, no insignificant
 * whitespace, numbers in ECMAScript form with negative zero written as 0. */
export const canonicalText = (value: Json): string => {
  if (value === null || typeof value === "boolean") return JSON.stringify(value)
  if (typeof value === "string") return scalar(value)
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("a number is not finite")
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalText).join(",")}]`
  if (!isJsonObject(value)) throw new Error("a value is not JSON")
  return `{${Object.keys(value).sort().map(key => `${scalar(key)}:${canonicalText(value[key]!)}`).join(",")}}`
}

export const canonicalBytes = (value: Json): Uint8Array => encoder.encode(canonicalText(value))

const frozen = (value: Json): Json => {
  if (Array.isArray(value)) return Object.freeze(value.map(frozen))
  if (isJsonObject(value)) return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, held]) => [key, frozen(held)])))
  return value
}

/** Reads canonical JSON only: the value must spell back to the exact text it was read from. */
export const parseCanonicalText = (text: string): Json => {
  const value = JSON.parse(text) as Json
  if (canonicalText(value) !== text) throw new Error("JSON is not canonical")
  return frozen(value)
}

export const parseCanonical = (bytes: Uint8Array): Json => parseCanonicalText(decoder.decode(bytes))

/** The canonical value held by bytes, or undefined when the bytes are anything else. */
export const canonicalOrUndefined = (bytes: Uint8Array): Json | undefined => {
  try {
    return parseCanonical(bytes)
  } catch {
    return undefined
  }
}
