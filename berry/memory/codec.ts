export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })

/** The only durable JSON spelling in memory. */
export class CanonicalCodec {
  encode(value: Json): Uint8Array {
    return encoder.encode(this.stringify(value))
  }

  decode(bytes: Uint8Array): Json {
    return JSON.parse(decoder.decode(bytes)) as Json
  }

  stringify(value: Json): string {
    if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value)
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("canonical codec refuses a non-finite number")
      return JSON.stringify(value)
    }
    if (Array.isArray(value)) return `[${value.map((held) => this.stringify(held)).join(",")}]`
    const object = value as { readonly [key: string]: Json }
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${this.stringify(object[key] as Json)}`).join(",")}}`
  }

  isRecord(value: unknown): value is { readonly [key: string]: Json } {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }
}
