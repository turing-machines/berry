// A machine snapshot holds each owner's fold as of that owner's own revision.
// It is a cache of History, never a second record: an owner discards a section
// whose fold id or bytes it does not accept and replays History instead.
export type Section = Readonly<{revision: number; fold: string; bytes: Uint8Array}>

const magic = 0x42534e31 // "BSN1"

export function encodeSnapshot(sections: ReadonlyMap<string, Section>): Uint8Array {
  const header: [string, number, string, number][] = []
  let length = 0
  for (const [name, section] of sections) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name) || !Number.isSafeInteger(section.revision) || section.revision < 0 || typeof section.fold !== 'string')
      throw new Error('Invalid snapshot section')
    header.push([name, section.revision, section.fold, section.bytes.byteLength])
    length += section.bytes.byteLength
  }
  const text = new TextEncoder().encode(JSON.stringify(header)), bytes = new Uint8Array(8 + text.byteLength + length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, magic); view.setUint32(4, text.byteLength)
  bytes.set(text, 8)
  let offset = 8 + text.byteLength
  for (const section of sections.values()) {bytes.set(section.bytes, offset); offset += section.bytes.byteLength}
  return bytes
}

export function decodeSnapshot(bytes: Uint8Array): ReadonlyMap<string, Section> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 8 || view.getUint32(0) !== magic || 8 + view.getUint32(4) > bytes.byteLength) throw new Error('Invalid snapshot')
  const header = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(8, 8 + view.getUint32(4)))) as unknown
  if (!Array.isArray(header)) throw new Error('Invalid snapshot')
  const sections = new Map<string, Section>()
  let offset = 8 + view.getUint32(4)
  for (const item of header) {
    if (!Array.isArray(item) || item.length !== 4 || typeof item[0] !== 'string' || !Number.isSafeInteger(item[1]) || item[1] < 0
      || typeof item[2] !== 'string' || !Number.isSafeInteger(item[3]) || item[3] < 0 || offset + item[3] > bytes.byteLength
      || sections.has(item[0])) throw new Error('Invalid snapshot')
    sections.set(item[0], Object.freeze({revision: item[1], fold: item[2], bytes: bytes.subarray(offset, offset += item[3])}))
  }
  if (offset !== bytes.byteLength) throw new Error('Invalid snapshot')
  return sections
}
