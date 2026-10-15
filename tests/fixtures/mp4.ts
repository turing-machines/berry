// Minimal ISO BMFF files: boxes of size, type and payload, with one track
// whose chunk offset table points into the media data.
export const ascii = (text: string) => new TextEncoder().encode(text)
export function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((total, part) => total + part.length, 0), result = new Uint8Array(size)
  new DataView(result.buffer).setUint32(0, size); result.set(ascii(type), 4)
  let offset = 8
  for (const part of parts) {result.set(part, offset); offset += part.length}
  return result
}
export const concat = (...parts: Uint8Array[]) => box('xxxx', ...parts).subarray(8)
// A full box: version and flags, then its own payload.
export const full = (type: string, payload: Uint8Array) => box(type, new Uint8Array(4), payload)
function offsets(wide: boolean, values: readonly number[]) {
  const table = new Uint8Array(4 + values.length * (wide ? 8 : 4)), view = new DataView(table.buffer)
  view.setUint32(0, values.length)
  values.forEach((value, index) => wide ? view.setBigUint64(4 + index * 8, BigInt(value)) : view.setUint32(4 + index * 4, value))
  return full(wide ? 'co64' : 'stco', table)
}
const index = (table: Uint8Array, extra: Uint8Array[] = []) =>
  box('moov', box('mvhd', new Uint8Array(12)), box('trak', box('mdia', box('minf', box('stbl', table, ...extra)))))
const ftyp = box('ftyp', ascii('isom'), new Uint8Array(4), ascii('isomavc1'))
export const chunks = [ascii('first chunk'), ascii('second chunk')]

// Original layout: ftyp, free, mdat, moov, as video providers commonly return.
export function trailing(wide: boolean, extra: Uint8Array[] = []) {
  const free = box('free'), data = box('mdat', ...chunks), start = ftyp.length + free.length + 8
  return concat(ftyp, free, data, index(offsets(wide, [start, start + chunks[0]!.length]), extra))
}
export function chunkOffsets(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength), text = new TextDecoder('latin1').decode(file)
  const wide = text.includes('co64'), at = text.indexOf(wide ? 'co64' : 'stco') + 8
  return Array.from({length: view.getUint32(at)}, (_, entry) => wide ? Number(view.getBigUint64(at + 4 + entry * 8)) : view.getUint32(at + 4 + entry * 4))
}
export const types = (file: Uint8Array) => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength), found: string[] = []
  for (let offset = 0; offset < file.length; offset += view.getUint32(offset)) found.push(new TextDecoder().decode(file.subarray(offset + 4, offset + 8)))
  return found
}

