import { parseJson } from "./parse-json.cjs"
import { decodeUtf8, encodeUtf8 } from "./utf8.ts"
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** Repair can normalize a provider's spelling only after every opened
 * container and quoted string closed. It must never complete a cut operand. */
export const jsonStructureComplete = (source: string): boolean => {
  const closing: string[] = []
  let quote: string | undefined
  let opened = false
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!
    if (quote !== undefined) {
      if (char === "\\") at++
      else if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") quote = char
    else if (char === "{" || char === "[") { closing.push(char === "{" ? "}" : "]"); opened = true }
    else if (char === "}" || char === "]") { if (closing.pop() !== char) return false }
  }
  return opened && closing.length === 0 && quote === undefined
}

// An unpaired surrogate has no canonical UTF-8 spelling, so it can never be
// encoded or read back byte for byte. The native scan is used where the
// runtime has it; the loop keeps the same law on older engines.
const nativeWellFormed = (String.prototype as unknown as { isWellFormed?: (this: string) => boolean }).isWellFormed
const wellFormed = (value: string): boolean => {
  if (nativeWellFormed !== undefined) return nativeWellFormed.call(value)
  for (let at = 0; at < value.length; at += 1) {
    const unit = value.charCodeAt(at)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++at)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false
  }
  return true
}
const scalar = (value: string): string => {
  if (!wellFormed(value)) throw new Error("string contains an unpaired surrogate")
  return JSON.stringify(value)
}

export const isJsonObject = (value: unknown): value is Readonly<Record<string, Json>> => typeof value === "object" && value !== null && !Array.isArray(value)

export const jsonObject = (value: unknown, name: string): Readonly<Record<string, Json>> => {
  if (!isJsonObject(value)) throw new Error(`${name} is not a JSON object`)
  return value
}

export const jsonText = (value: Json): string => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return typeof value === "string" ? scalar(value) : JSON.stringify(value)
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("number is not finite")
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map(jsonText).join(",")}]`
  if (!isJsonObject(value)) throw new Error("value is not canonical JSON")
  return `{${Object.keys(value).sort().map((key) => `${scalar(key)}:${jsonText(value[key] as Json)}`).join(",")}}`
}

const immutable = (value: Json): Json => {
  if (Array.isArray(value)) return Object.freeze(value.map(immutable))
  if (isJsonObject(value)) return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, held]) => [key, immutable(held)])))
  return value
}

export const encodeJson = (value: Json): Uint8Array => encodeUtf8(jsonText(value))

/** Canonical text is the one spelling of its value: the read re-encodes and compares. */
export const decodeJsonText = (text: string): Json => {
  const value = parseJson(text) as Json
  if (jsonText(value) !== text) throw new Error("JSON is not canonical")
  return immutable(value)
}

export const decodeJson = (bytes: Uint8Array): Json => decodeJsonText(decodeUtf8(bytes))
