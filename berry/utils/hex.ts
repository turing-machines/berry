export const HEX_PATTERN = "^(?:[0-9a-f]{2})*$"
const HEX = new RegExp(HEX_PATTERN)
const DIGITS = new TextEncoder().encode("0123456789abcdef")
const ASCII = new TextDecoder()

export const isHex = (value: unknown): value is string => typeof value === "string" && HEX.test(value)

export const decodeHex = (text: string): Uint8Array => {
  if (!isHex(text)) throw new Error("data is not lowercase hexadecimal bytes")
  return Uint8Array.from({ length: text.length / 2 }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

/** One flat string. Concatenating octets built a rope of 32 pieces per address, and every map keyed by addresses
 * held ~860 bytes per key: a machine's indexes grew by kilobytes per session. */
export const encodeHex = (bytes: Uint8Array): string => {
  const text = new Uint8Array(bytes.length * 2)
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at]!
    text[at * 2] = DIGITS[byte >> 4]!
    text[at * 2 + 1] = DIGITS[byte & 15]!
  }
  return ASCII.decode(text)
}
