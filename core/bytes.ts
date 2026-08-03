/**
 * Bytes on the tape. Blocks are JSON, so raw bytes travel as base64 — encoded
 * here with no platform APIs, portable as-is.
 */

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const IDX = new Map([...ABC].map((c, i) => [c, i]))

export function toBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += ABC[a >> 2]! + ABC[((a & 3) << 4) | ((b ?? 0) >> 4)]!
    out += b === undefined ? '=' : ABC[((b & 15) << 2) | ((c ?? 0) >> 6)]!
    out += c === undefined ? '=' : ABC[c & 63]!
  }
  return out
}

export function fromBase64(s: string): Uint8Array {
  const chars = [...s].filter((c) => IDX.has(c))
  const out = new Uint8Array(Math.floor((chars.length * 3) / 4))
  let o = 0
  for (let i = 0; i + 1 < chars.length; i += 4) {
    const [a, b, c, d] = [IDX.get(chars[i]!)!, IDX.get(chars[i + 1]!)!, IDX.get(chars[i + 2] ?? ''), IDX.get(chars[i + 3] ?? '')]
    out[o++] = (a << 2) | (b >> 4)
    if (c !== undefined) out[o++] = ((b & 15) << 4) | (c >> 2)
    if (d !== undefined && c !== undefined) out[o++] = ((c & 3) << 6) | d
  }
  return out.subarray(0, o)
}

export const utf8Encode = (s: string): Uint8Array => new TextEncoder().encode(s)

/** Decode as UTF-8 text, or null if the bytes are not text. */
export function utf8Decode(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.includes('\u0000') ? null : text
  } catch {
    return null
  }
}
