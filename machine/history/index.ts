// History's content index as a log-structured merge tree: a sorted run of
// fixed-width records read in place from a snapshot, and an in-memory table of
// the entries published after it. Opening keeps the run's bytes and decodes
// only the entries a reader asks for; saving a snapshot merges both tables.

const keyBytes = 32
const empty = Buffer.alloc(0)

function key(ref: string): Buffer {
  return ref.length === 71 && ref.startsWith('sha256:') ? Buffer.from(ref.slice(7), 'hex') : empty
}

// Records of `width` bytes, each starting with its 32-byte address, in
// ascending byte order.
export class SortedRun {
  readonly count: number
  readonly bytes: Buffer
  readonly #offset: number
  readonly #width: number

  constructor(bytes: Buffer, offset: number, count: number, width: number) {
    if (offset + count * width > bytes.byteLength) throw new Error('Truncated snapshot run')
    this.bytes = bytes; this.#offset = offset; this.count = count; this.#width = width
  }

  find(ref: string): number {
    const target = key(ref)
    if (target.byteLength !== keyBytes) return -1
    let low = 0, high = this.count - 1
    while (low <= high) {
      const middle = (low + high) >>> 1, start = this.offset(middle)
      const order = target.compare(this.bytes, start, start + keyBytes)
      if (order === 0) return middle
      if (order > 0) low = middle + 1
      else high = middle - 1
    }
    return -1
  }

  offset(index: number): number { return this.#offset + index * this.#width }
  ref(index: number): string { return 'sha256:' + this.bytes.toString('hex', this.offset(index), this.offset(index) + keyBytes) }
  uint(index: number, field: number): number { return this.bytes.readUInt32LE(this.offset(index) + keyBytes + field * 4) }
}

// One History table: the snapshot's run, overridden and extended by later
// entries. Run entries are decoded on each read and never retained.
export class Table<V> {
  readonly #run: SortedRun | undefined
  readonly #decode: (index: number) => V
  readonly #overlay = new Map<string, V>()
  #added = 0

  constructor(run?: SortedRun, decode?: (index: number) => V) {
    this.#run = run
    this.#decode = decode ?? (() => {throw new Error('Table has no run')})
  }

  get(ref: string): V | undefined {
    const value = this.#overlay.get(ref)
    if (value !== undefined || !this.#run) return value
    const index = this.#run.find(ref)
    return index < 0 ? undefined : this.#decode(index)
  }

  has(ref: string): boolean {
    return this.#overlay.has(ref) || this.#run !== undefined && this.#run.find(ref) >= 0
  }

  set(ref: string, value: V): void {
    if (!this.#overlay.has(ref) && !(this.#run && this.#run.find(ref) >= 0)) this.#added++
    this.#overlay.set(ref, value)
  }

  get size(): number { return (this.#run?.count ?? 0) + this.#added }
  // Entries held in memory over the run.
  get overlay(): number { return this.#overlay.size }

  *[Symbol.iterator](): IterableIterator<[string, V]> {
    if (this.#run) for (let index = 0; index < this.#run.count; index++) {
      const ref = this.#run.ref(index)
      if (!this.#overlay.has(ref)) yield [ref, this.#decode(index)]
    }
    yield* this.#overlay
  }
}

// Fixed-width little-endian fields over a growing buffer.
export class SectionWriter {
  #bytes = Buffer.alloc(1 << 16)
  #length = 0

  // Callers take the offset before touching #bytes: reserving may replace it.
  #reserve(count: number): number {
    if (this.#length + count > this.#bytes.byteLength) {
      const grown = Buffer.alloc(Math.max(this.#bytes.byteLength * 2, this.#length + count))
      this.#bytes.copy(grown, 0, 0, this.#length)
      this.#bytes = grown
    }
    const offset = this.#length
    this.#length += count
    return offset
  }

  uint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) throw new Error('Snapshot field out of range')
    const offset = this.#reserve(4)
    this.#bytes.writeUInt32LE(value, offset)
  }

  text(value: string): void {
    const bytes = Buffer.from(value, 'utf8')
    this.uint(bytes.byteLength)
    const offset = this.#reserve(bytes.byteLength)
    bytes.copy(this.#bytes, offset)
  }

  ref(value: string): void {
    if (!/^sha256:[0-9a-f]{64}$/.test(value)) throw new Error('Invalid content reference')
    const offset = this.#reserve(keyBytes)
    this.#bytes.write(value.slice(7), offset, 'hex')
  }

  zero(count: number): void {
    const offset = this.#reserve(count)
    this.#bytes.fill(0, offset, offset + count)
  }

  finish(): Uint8Array { return new Uint8Array(this.#bytes.buffer, this.#bytes.byteOffset, this.#length).slice() }
}

export class SectionReader {
  readonly bytes: Buffer
  offset = 0

  constructor(bytes: Uint8Array) { this.bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) }

  uint(): number {
    if (this.offset + 4 > this.bytes.byteLength) throw new Error('Truncated snapshot section')
    const value = this.bytes.readUInt32LE(this.offset)
    this.offset += 4
    return value
  }

  text(): string {
    const length = this.uint()
    if (this.offset + length > this.bytes.byteLength) throw new Error('Truncated snapshot section')
    return new TextDecoder('utf-8', {fatal: true}).decode(this.bytes.subarray(this.offset, this.offset += length))
  }

  ref(): string {
    if (this.offset + keyBytes > this.bytes.byteLength) throw new Error('Truncated snapshot section')
    return 'sha256:' + this.bytes.toString('hex', this.offset, this.offset += keyBytes)
  }

  run(width: number): SortedRun {
    const count = this.uint(), run = new SortedRun(this.bytes, this.offset, count, width)
    this.offset += count * width
    return run
  }

  skip(count: number): number {
    if (this.offset + count > this.bytes.byteLength) throw new Error('Truncated snapshot section')
    const offset = this.offset
    this.offset += count
    return offset
  }

  get done(): boolean { return this.offset === this.bytes.byteLength }
}
