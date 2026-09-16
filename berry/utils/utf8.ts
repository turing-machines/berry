const encoder = new TextEncoder()
const strict = new TextDecoder("utf-8", { fatal: true })
const replacement = new TextDecoder("utf-8")
const literal = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

export const encodeUtf8 = (text: string): Uint8Array => encoder.encode(text)
export const decodeUtf8 = (bytes: Uint8Array, fatal = true): string => (fatal ? strict : replacement).decode(bytes)
/** Preserve every source character when byte spans must round-trip exactly. */
export const decodeUtf8Literal = (bytes: Uint8Array): string => literal.decode(bytes)
