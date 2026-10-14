// Exact retained text: reject malformed bytes and preserve a leading U+FEFF.
// Protocol readers that consume a BOM have a different decoding contract.
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)
}

// TextEncoder's UTF-8 length without allocating a buffer or per-character strings.
// An unpaired surrogate occupies three replacement bytes.
export function utf8Length(text: string): number {
  let bytes = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code <= 0x7f) bytes++
    else if (code <= 0x7ff) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4; index++
    } else bytes += 3
  }
  return bytes
}
