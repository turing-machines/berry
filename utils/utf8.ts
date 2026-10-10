// TextEncoder's UTF-8 length without allocating the encoded buffer. Iteration
// joins surrogate pairs; an unpaired surrogate occupies three replacement bytes.
export function utf8Length(text: string): number {
  let bytes = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
  }
  return bytes
}
