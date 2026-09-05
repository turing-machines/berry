const encoder = new TextEncoder()
const strict = new TextDecoder("utf-8", { fatal: true })
const replacement = new TextDecoder("utf-8")

export const encodeUtf8 = (text: string): Uint8Array => encoder.encode(text)
export const decodeUtf8 = (bytes: Uint8Array, fatal = true): string => (fatal ? strict : replacement).decode(bytes)
