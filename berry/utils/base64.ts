export const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return globalThis.btoa(binary)
}

/** Native decoders accept whitespace and nonzero padding bits; the wire does not. */
export const decodeBase64 = (text: string): Uint8Array => {
  let binary: string
  try { binary = globalThis.atob(text) } catch { throw new Error("data is not canonical base64") }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  if (encodeBase64(bytes) !== text) throw new Error("data is not canonical base64")
  return bytes
}
