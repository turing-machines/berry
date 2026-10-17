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

// Fixed-width little-endian fields over a growing buffer. Content addresses are
// stored once as 32 raw bytes and referenced by their position.
export class SnapshotWriter {
  #bytes = new Uint8Array(1 << 16)
  #view = new DataView(this.#bytes.buffer)
  #length = 0
  readonly #refs = new Map<string, number>()
  readonly #table: string[] = []

  #reserve(count: number): number {
    if (this.#length + count > this.#bytes.byteLength) {
      const grown = new Uint8Array(Math.max(this.#bytes.byteLength * 2, this.#length + count))
      grown.set(this.#bytes.subarray(0, this.#length))
      this.#bytes = grown; this.#view = new DataView(grown.buffer)
    }
    const offset = this.#length
    this.#length += count
    return offset
  }

  uint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new Error('Snapshot field out of range')
    const offset = this.#reserve(4)
    this.#view.setUint32(offset, value, true)
  }

  text(value: string): void {
    const bytes = new TextEncoder().encode(value)
    this.uint(bytes.byteLength)
    const offset = this.#reserve(bytes.byteLength)
    this.#bytes.set(bytes, offset)
  }

  ref(value: string): void {
    let index = this.#refs.get(value)
    if (index === undefined) {
      if (!/^sha256:[0-9a-f]{64}$/.test(value)) throw new Error('Invalid content reference')
      this.#refs.set(value, index = this.#table.length)
      this.#table.push(value)
    }
    this.uint(index)
  }

  // The reference table precedes the fields that index it.
  finish(): Uint8Array {
    const table = new Uint8Array(4 + this.#table.length * 32)
    new DataView(table.buffer).setUint32(0, this.#table.length, true)
    for (const [index, ref] of this.#table.entries()) Buffer.from(table.buffer, 4 + index * 32, 32).write(ref.slice(7), 'hex')
    const bytes = new Uint8Array(table.byteLength + this.#length)
    bytes.set(table); bytes.set(this.#bytes.subarray(0, this.#length), table.byteLength)
    return bytes
  }
}

export class SnapshotReader {
  readonly #bytes: Uint8Array
  readonly #view: DataView
  readonly #refs: string[]
  #offset: number

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const count = this.#view.getUint32(0, true)
    if (4 + count * 32 > bytes.byteLength) throw new Error('Invalid snapshot section')
    const hex = Buffer.from(bytes.buffer, bytes.byteOffset + 4, count * 32).toString('hex')
    this.#refs = Array.from({length: count}, (_, index) => 'sha256:' + hex.slice(index * 64, index * 64 + 64))
    this.#offset = 4 + count * 32
  }

  uint(): number {
    if (this.#offset + 4 > this.#bytes.byteLength) throw new Error('Truncated snapshot section')
    const value = this.#view.getUint32(this.#offset, true)
    this.#offset += 4
    return value
  }

  text(): string {
    const length = this.uint()
    if (this.#offset + length > this.#bytes.byteLength) throw new Error('Truncated snapshot section')
    return new TextDecoder('utf-8', {fatal: true}).decode(this.#bytes.subarray(this.#offset, this.#offset += length))
  }

  ref(): string {
    const value = this.#refs[this.uint()]
    if (value === undefined) throw new Error('Invalid snapshot reference')
    return value
  }

  get done(): boolean {return this.#offset === this.#bytes.byteLength}
}
