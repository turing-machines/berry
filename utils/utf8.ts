// Exact retained text: reject malformed bytes and preserve a leading U+FEFF.
// Protocol readers that consume a BOM have a different decoding contract.
export function createUtf8Decoder(): TextDecoder {
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
}

// A complete decode resets the decoder. Only streams need a private instance
// to carry a partial character between chunks.
let complete: TextDecoder | undefined
export function decodeUtf8(bytes: Uint8Array): string {
  return (complete ??= createUtf8Decoder()).decode(bytes)
}

// End a byte window before an incomplete code point. Input is valid UTF-8;
// callers own validation of the requested window and its starting boundary.
export function utf8End(bytes: Uint8Array, end: number): number {
  end = Math.min(bytes.length, end)
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
  return end
}

// A display preview consumes a leading BOM and omits incomplete trailing bytes.
// Exact retained content uses decodeUtf8 instead.
export function utf8Preview(text: string, limit: number): string {
  return new TextDecoder().decode(new TextEncoder().encode(text.slice(0, limit)).subarray(0, limit), {stream: true})
}

// Each UTF-16 code unit accounts for one to three UTF-8 bytes. A surrogate
// pair uses four for two units. Only the overlap needs an exact count.
export function fitsUtf8(text: string, byteLimit: number): boolean {
  return text.length * 3 <= byteLimit || (text.length <= byteLimit && utf8Length(text) <= byteLimit)
}

// A JSON string includes its quotes and escapes. Raw UTF-8 replaces an
// unpaired surrogate with U+FFFD; JSON spells the same code unit as \uXXXX.
export function utf8Length(text: string, form: 'text' | 'json-string' = 'text'): number {
  const quoted = form === 'json-string'
  // ASCII is already its wire length until a JSON escape or a non-ASCII unit.
  const start = text.search(quoted ? /["\\]|[^\x20-\x7e]/ : /[^\x00-\x7f]/)
  if (start < 0) return text.length + (quoted ? 2 : 0)
  let bytes = start + (quoted ? 2 : 0)
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code <= 0x7f) {
      bytes++
      if (quoted) {
        if (code === 34 || code === 92) bytes++ // quote or backslash
        // Backspace, tab, newline, form feed and carriage return have short escapes.
        else if (code < 32) bytes += code >= 8 && code <= 13 && code !== 11 ? 1 : 5
      }
    } else if (code <= 0x7ff) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4; index++
    } else bytes += quoted && code >= 0xd800 && code <= 0xdfff ? 6 : 3
  }
  return bytes
}
