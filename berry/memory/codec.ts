export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })
const fractionMask = (1n << 52n) - 1n

const scalarString = (value: string): string => {
  for (let at = 0; at < value.length; at += 1) {
    const unit = value.charCodeAt(at)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(at + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("canonical codec refuses an unpaired surrogate")
      at += 1
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new Error("canonical codec refuses an unpaired surrogate")
    }
  }
  return JSON.stringify(value)
}

const compareCodePoints = (left: string, right: string): number => {
  const a = left[Symbol.iterator]()
  const b = right[Symbol.iterator]()
  while (true) {
    const av = a.next()
    const bv = b.next()
    if (av.done || bv.done) return av.done === bv.done ? 0 : av.done ? -1 : 1
    const ac = av.value.codePointAt(0) as number
    const bc = bv.value.codePointAt(0) as number
    if (ac !== bc) return ac - bc
  }
}

/** The exact decimal value of one finite IEEE-754 binary64 number. Host
 * printers and exponent thresholds therefore cannot participate in identity. */
const canonicalNumber = (value: number): string => {
  if (!Number.isFinite(value)) throw new Error("canonical codec refuses a non-finite number")
  if (value === 0) return "0"
  const buffer = new ArrayBuffer(8)
  const view = new DataView(buffer)
  view.setFloat64(0, Math.abs(value), false)
  const bits = view.getBigUint64(0, false)
  const exponent = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & fractionMask
  const coefficient = exponent === 0 ? fraction : (1n << 52n) | fraction
  const binaryExponent = exponent === 0 ? -1074 : exponent - 1023 - 52
  let spelling: string
  if (binaryExponent >= 0) {
    spelling = (coefficient << BigInt(binaryExponent)).toString()
  } else {
    let scale = -binaryExponent
    let decimal = coefficient * (5n ** BigInt(scale))
    while (scale > 0 && decimal % 10n === 0n) {
      decimal /= 10n
      scale -= 1
    }
    const digits = decimal.toString()
    if (scale === 0) spelling = digits
    else if (digits.length > scale) spelling = `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`
    else spelling = `0.${"0".repeat(scale - digits.length)}${digits}`
  }
  return value < 0 ? `-${spelling}` : spelling
}

/** The one spelling of byte equality every memory law compares with. */
export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((held, at) => held === right[at])

/** The only durable JSON spelling in memory. */
export class CanonicalCodec {
  /** The Draft-7 assertion for the exact value domain this codec accepts (§9).
   * Tool schemas reuse it so a description never stands in for a type. */
  static readonly valueSchema = Object.freeze({
    type: Object.freeze(["null", "boolean", "number", "string", "array", "object"] as const),
  })

  encode(value: Json): Uint8Array {
    return encoder.encode(this.stringify(value))
  }

  decode(bytes: Uint8Array): Json {
    const value = JSON.parse(decoder.decode(bytes)) as Json
    const canonical = this.encode(value)
    if (!sameBytes(canonical, bytes)) throw new Error("value is not canonical")
    return value
  }

  stringify(value: Json): string {
    if (value === null || typeof value === "boolean") return JSON.stringify(value)
    if (typeof value === "string") return scalarString(value)
    if (typeof value === "number") return canonicalNumber(value)
    if (Array.isArray(value)) return `[${value.map((held) => this.stringify(held)).join(",")}]`
    if (typeof value !== "object") throw new Error("canonical codec refuses a non-JSON value")
    const object = value as { readonly [key: string]: Json }
    return `{${Object.keys(object).sort(compareCodePoints).map((key) => `${scalarString(key)}:${this.stringify(object[key] as Json)}`).join(",")}}`
  }

  /** The one JSON-record predicate; hand-rolled copies are the same law
   * mis-spelled. */
  static isRecord(value: unknown): value is { readonly [key: string]: Json } {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }
}
