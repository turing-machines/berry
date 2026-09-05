export const HEX_PATTERN = "^(?:[0-9a-f]{2})*$"
const HEX = new RegExp(HEX_PATTERN)
const OCTETS = Object.freeze(Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0")))

export const isHex = (value: unknown): value is string => typeof value === "string" && HEX.test(value)

export const decodeHex = (text: string): Uint8Array => {
  if (!isHex(text)) throw new Error("data is not lowercase hexadecimal bytes")
  return Uint8Array.from({ length: text.length / 2 }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

/** Frequent graph address rendering avoids temporary arrays and number formatting. */
export const encodeHex = (bytes: Uint8Array): string => {
  let text = ""
  for (const byte of bytes) text += OCTETS[byte]!
  return text
}
