export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })

const scalar = (value: string): string => {
  for (let at = 0; at < value.length; at += 1) {
    const unit = value.charCodeAt(at)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++at)
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("string contains an unpaired surrogate")
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new Error("string contains an unpaired surrogate")
  }
  return JSON.stringify(value)
}

const compare = (left: string, right: string): number => {
  const a = [...left]
  const b = [...right]
  for (let at = 0; at < Math.min(a.length, b.length); at += 1) {
    const order = ((a[at] as string).codePointAt(0) as number) - ((b[at] as string).codePointAt(0) as number)
    if (order !== 0) return order
  }
  return a.length - b.length
}

export const isJsonObject = (value: unknown): value is Readonly<Record<string, Json>> => typeof value === "object" && value !== null && !Array.isArray(value)

const stringify = (value: Json): string => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return typeof value === "string" ? scalar(value) : JSON.stringify(value)
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("number is not finite")
    return JSON.stringify(Object.is(value, -0) ? 0 : value)
  }
  if (Array.isArray(value)) return `[${value.map(stringify).join(",")}]`
  if (!isJsonObject(value)) throw new Error("value is not canonical JSON")
  return `{${Object.keys(value).sort(compare).map((key) => `${scalar(key)}:${stringify(value[key] as Json)}`).join(",")}}`
}

export const encodeJson = (value: Json): Uint8Array => encoder.encode(stringify(value))

export const jsonText = (value: Json): string => stringify(value)

export const decodeJson = (bytes: Uint8Array): Json => {
  const text = decoder.decode(bytes)
  const value = JSON.parse(text) as Json
  if (stringify(value) !== text) throw new Error("JSON is not canonical")
  return value
}
