export const BYTE_PATTERN = "^(?:[0-9a-f]{2})*$"
const BYTE_TEXT = new RegExp(BYTE_PATTERN)

export const isByteText = (value: unknown): value is string => typeof value === "string" && BYTE_TEXT.test(value)

export const decodeBytes = (text: string): Uint8Array => {
  if (!isByteText(text)) throw new Error("data is not lowercase hexadecimal bytes")
  return Uint8Array.from({ length: text.length / 2 }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

export const encodeBytes = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
