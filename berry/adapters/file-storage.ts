import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, linkSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { zstdCompressSync, zstdDecompressSync } from "node:zlib"
import { join } from "node:path"
import { Address, type MemoryDomain } from "../memory/address.ts"
import { FRAME_HEADER_BYTES, RAW, ZSTD, crc32, digestOf, encodeFrame, readFrame, readFrameHeader } from "../memory/frame.ts"
import { Memory, type ByteStorage } from "../memory/memory.ts"
import type { HeadPort } from "../processor/port.ts"

/**
 * THE RECORD'S MEDIUM. One epoch rests as a run of append-only SEGMENTS of
 * frames (memory/frame.ts) with a sidecar INDEX per sealed segment, a
 * two-slot HEAD, and the DICTIONARY its compressed frames name — the shape
 * every content-addressed store converged on once it outgrew one file per
 * object (git packs and .idx, restic, borg, Perkeep, CAR v2).
 *
 *   epochs/<id>/segments/000001.log   append-only; sealed at the cap
 *   epochs/<id>/segments/000001.idx   fan-out 256 + sorted digests + offsets
 *   epochs/<id>/dictionaries/1        zstd dictionary the frames name
 *   epochs/<id>/head                  two slots, counter and CRC each
 *
 * The index is a cache of the segment, never the truth: absent or torn, it
 * is rebuilt by reading frame headers alone. Open reads the sealed indexes
 * and scans only the active segment, so 10K, 100K and 1M entries open
 * alike. Memory re-derives every identity on read; this medium verifies the
 * frame's CRC and answers the exact canonical bytes.
 */
const SEGMENT_BYTES = 256 * 1024 * 1024
const COMPRESS_FROM = 128
const SEGMENT_NAME = /^(\d{6})\.log$/
const INDEX_MAGIC = new Uint8Array([0x42, 0x45, 0x52, 0x52, 0x59, 0x49, 0x44, 0x58, 0x01])
const INDEX_ENTRY_BYTES = 32 + 8 + 4
const FANOUT_BYTES = 256 * 4
const SLOT_BYTES = 128

/** The vocabulary every block shares: the raw zstd dictionary an epoch is
 * born with. Keys, prefixes and the words a record repeats — what a small
 * frame cannot learn on its own (a 300-byte JSON compresses to nothing
 * without a dictionary). */
const VOCABULARY = new TextEncoder().encode([
  '{"body":{"kind":"result","call":"sha256:","at":0,"content":[{"kind":"json","value":{"ok":true,"exitCode":0,"signal":null,"stdoutBytes":0,"stderrBytes":0}},{"kind":"text","text":"stdout\\n"}]},"parents":["sha256:"],"provenance":"processor"}',
  '{"body":{"kind":"output","status":"completed","items":[{"kind":"text","text":""},{"kind":"call","tool":"bash","args":{"command":"","cwd":"/workspace"}}],"continuation":[{"format":"unknown","index":0,"text":""}],"usage":{"inputTokens":0,"outputTokens":0,"totalTokens":0}},"parents":["sha256:"],"provenance":"model"}',
  '{"body":{"kind":"input","content":[{"kind":"json","value":{"process":"process:","sequence":0,"event":"stdout","bytes":0}},{"kind":"text","text":""}]},"parents":["sha256:"],"provenance":"process"}',
  '{"body":{"kind":"data","content":[{"kind":"json","value":{"tree":[]}},{"kind":"block","block":"sha256:"}]},"parents":[],"provenance":"world"}',
  '{"body":{"kind":"bytes","mediaType":"text/plain","size":0,"chunks":[{"leaf":"sha256:","size":0}]},"parents":["sha256:"],"provenance":"world"}',
  '"bindings":["/workspace/"],"mediaType":"text/markdown","path":"","size":0,"offset":1,"limit":0,"column":0,"lines":0,"total":0,"next":{"offset":1},"ms":0,"created":true,"replaced":{"size":0},"bytes":0',
  '"launch":{"command":"","kind":"command","wake":true,"route":{"url":"http://127.0.0.1:","title":""}},"process":"process:","state":"running","awaited":"stdout","outcome":"event","written":0,"ended":false,"held":0',
  '"error":{"code":"parse_failure","message":""},"ok":false "tool_failed" "address_not_found" "route_gone" [live route published: at /route/process%3A — [live route address — held only by the process registry]]',
  '"tool":"load","args":{"from":"#","offset":1,"limit":0} "tool":"store","args":{"text":"","json":{},"tree":{"":"#"},"sequence":["#"],"blocks":["#"]} "tool":"call","args":{"system":"","base":"head","argument":"","steps":0} "tool":"spawn" "tool":"stdin" "tool":"stop" "tool":"read_file" "tool":"read_directory" "tool":"write_file" "tool":"web_search","args":{"query":""} "tool":"web_fetch","args":{"url":"https://"}',
  "text/html text/javascript text/x-shellscript application/json application/octet-stream image/png sha256: process: /workspace/.tmp/ https://github.com/ https://raw.githubusercontent.com/",
].join("\n"))

/** The one durable-write law beside the record: staged bytes, an atomic
 * rename, and the directory entry fsynced. */
const stagingPath = (directory: string): string => join(directory, `.staging-${process.pid}-${randomBytes(6).toString("hex")}`)

const syncDirectory = (directory: string): void => {
  const descriptor = openSync(directory, "r")
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

const replaceDurably = (directory: string, path: string, data: Uint8Array | string): void => {
  const staging = stagingPath(directory)
  writeFileSync(staging, data, { flush: true })
  renameSync(staging, path)
  syncDirectory(directory)
}

const oneLine = (value: string, name: string): string => {
  if (value === "" || /[\r\n]/.test(value)) throw new Error(`${name} must be one non-empty line`)
  return value
}

/** Create one installation fact without replacing a winner chosen by another
 * opener. The hard-link is the atomic create; the staging file is never the
 * authority. */
const installOnce = (directory: string, path: string, value: string): void => {
  const staging = stagingPath(directory)
  writeFileSync(staging, `${value}\n`, { flush: true })
  try {
    linkSync(staging, path)
    syncDirectory(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  } finally {
    unlinkSync(staging)
  }
}

const compareDigest = (bytes: Uint8Array, at: number, digest: Uint8Array): number => Buffer.compare(bytes.subarray(at, at + 32), digest)

type Located = Readonly<{ offset: number; length: number }>

/** A sealed segment's index: fan-out on the first digest byte, then sorted
 * 44-byte entries `digest ‖ u64 offset ‖ u32 length` — git's .idx shape,
 * held as one typed array so a million entries cost 44 MB and no objects. */
class SegmentIndex {
  readonly #fanout: Uint32Array
  readonly #entries: Uint8Array
  readonly #count: number

  private constructor(fanout: Uint32Array, entries: Uint8Array) {
    this.#fanout = fanout
    this.#entries = entries
    this.#count = entries.length / INDEX_ENTRY_BYTES
  }

  static of(located: ReadonlyMap<string, Located>): SegmentIndex {
    const rows = [...located].map(([hex, held]) => ({ digest: Buffer.from(hex, "hex"), ...held })).sort((left, right) => Buffer.compare(left.digest, right.digest))
    const entries = new Uint8Array(rows.length * INDEX_ENTRY_BYTES)
    const view = new DataView(entries.buffer)
    const fanout = new Uint32Array(256)
    for (const [at, row] of rows.entries()) {
      const base = at * INDEX_ENTRY_BYTES
      entries.set(row.digest, base)
      view.setBigUint64(base + 32, BigInt(row.offset))
      view.setUint32(base + 40, row.length)
      const bucket = row.digest[0] as number
      fanout[bucket] = (fanout[bucket] as number) + 1
    }
    for (let bucket = 1; bucket < 256; bucket += 1) fanout[bucket] = (fanout[bucket] as number) + (fanout[bucket - 1] as number)
    return new SegmentIndex(fanout, entries)
  }

  static decode(bytes: Uint8Array): SegmentIndex | undefined {
    if (bytes.length < INDEX_MAGIC.length + 4 + FANOUT_BYTES || Buffer.compare(bytes.subarray(0, INDEX_MAGIC.length), INDEX_MAGIC) !== 0) return undefined
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const count = view.getUint32(INDEX_MAGIC.length)
    const fanoutAt = INDEX_MAGIC.length + 4
    const entriesAt = fanoutAt + FANOUT_BYTES
    if (bytes.length !== entriesAt + count * INDEX_ENTRY_BYTES + 4) return undefined
    if (crc32(bytes.subarray(0, bytes.length - 4)) !== view.getUint32(bytes.length - 4)) return undefined
    const fanout = new Uint32Array(256)
    for (let bucket = 0; bucket < 256; bucket += 1) fanout[bucket] = view.getUint32(fanoutAt + bucket * 4)
    return new SegmentIndex(fanout, bytes.slice(entriesAt, entriesAt + count * INDEX_ENTRY_BYTES))
  }

  encode(): Uint8Array {
    const out = new Uint8Array(INDEX_MAGIC.length + 4 + FANOUT_BYTES + this.#entries.length + 4)
    const view = new DataView(out.buffer)
    out.set(INDEX_MAGIC, 0)
    view.setUint32(INDEX_MAGIC.length, this.#count)
    for (let bucket = 0; bucket < 256; bucket += 1) view.setUint32(INDEX_MAGIC.length + 4 + bucket * 4, this.#fanout[bucket] as number)
    out.set(this.#entries, INDEX_MAGIC.length + 4 + FANOUT_BYTES)
    view.setUint32(out.length - 4, crc32(out.subarray(0, out.length - 4)))
    return out
  }

  find(digest: Uint8Array): Located | undefined {
    const bucket = digest[0] as number
    let low = bucket === 0 ? 0 : (this.#fanout[bucket - 1] as number)
    let high = (this.#fanout[bucket] as number) - 1
    while (low <= high) {
      const middle = (low + high) >>> 1
      const order = compareDigest(this.#entries, middle * INDEX_ENTRY_BYTES, digest)
      if (order === 0) {
        const view = new DataView(this.#entries.buffer, this.#entries.byteOffset + middle * INDEX_ENTRY_BYTES, INDEX_ENTRY_BYTES)
        return { offset: Number(view.getBigUint64(32)), length: view.getUint32(40) }
      }
      if (order < 0) low = middle + 1
      else high = middle - 1
    }
    return undefined
  }
}

type Sealed = Readonly<{ path: string; descriptor: number; index: SegmentIndex }>
type Active = { number: number; path: string; descriptor: number; size: number; located: Map<string, Located> }

export type SegmentStoreOptions = Readonly<{
  /** The cap at which the active segment seals and a fresh one opens. */
  segmentBytes?: number
  /** The dictionary an epoch is born with; the epoch keeps its own copy. */
  dictionary?: Uint8Array
}>

/** Durable physical bytes of one epoch. Merkle laws remain owned by Memory. */
export class SegmentStore implements ByteStorage {
  readonly #directory: string
  readonly #segments: string
  readonly #cap: number
  readonly #dictionary: Uint8Array
  readonly #sealed: Sealed[] = []
  #active: Active

  constructor(directory: string, options: SegmentStoreOptions = {}) {
    this.#directory = directory
    this.#segments = join(directory, "segments")
    this.#cap = options.segmentBytes ?? SEGMENT_BYTES
    if (!Number.isSafeInteger(this.#cap) || this.#cap < FRAME_HEADER_BYTES) throw new Error("segmentBytes is invalid")
    if (existsSync(join(directory, "memory"))) throw new Error(`${directory} rests in the retired one-file-per-entry layout; move it aside and start fresh`)
    mkdirSync(this.#segments, { recursive: true })
    mkdirSync(join(directory, "dictionaries"), { recursive: true })
    this.#dictionary = this.#dictionaryOf(options.dictionary ?? VOCABULARY)
    const numbers = readdirSync(this.#segments).map((name) => SEGMENT_NAME.exec(name)?.[1]).filter((held): held is string => held !== undefined).map(Number).sort((left, right) => left - right)
    for (const number of numbers.slice(0, -1)) this.#sealed.push(this.#openSealed(number))
    this.#active = this.#openActive(numbers[numbers.length - 1] ?? 1)
  }

  read(address: Address): Uint8Array | undefined {
    const digest = digestOf(address)
    const active = this.#active.located.get(address.digest)
    if (active !== undefined) return this.#bytesAt(this.#active.descriptor, active)
    for (let at = this.#sealed.length - 1; at >= 0; at -= 1) {
      const sealed = this.#sealed[at] as Sealed
      const located = sealed.index.find(digest)
      if (located !== undefined) return this.#bytesAt(sealed.descriptor, located)
    }
    return undefined
  }

  write(address: Address, bytes: Uint8Array, domain: MemoryDomain): void {
    if (this.read(address) !== undefined) return
    const packed = domain === "block" && bytes.length >= COMPRESS_FROM ? zstdCompressSync(bytes, { dictionary: this.#dictionary }) : undefined
    const body = packed !== undefined && packed.length < bytes.length ? new Uint8Array(packed) : bytes
    const frame = encodeFrame({ domain, encoding: body === bytes ? RAW : ZSTD, digest: digestOf(address), body })
    const offset = this.#active.size
    let written = 0
    while (written < frame.length) written += writeSync(this.#active.descriptor, frame, written, frame.length - written, offset + written)
    fsyncSync(this.#active.descriptor)
    this.#active.size += frame.length
    this.#active.located.set(address.digest, { offset, length: frame.length })
    if (this.#active.size >= this.#cap) this.#seal()
  }

  close(): void {
    closeSync(this.#active.descriptor)
    for (const sealed of this.#sealed) closeSync(sealed.descriptor)
  }

  #dictionaryOf(born: Uint8Array): Uint8Array {
    const path = join(this.#directory, "dictionaries", "1")
    if (existsSync(path)) return new Uint8Array(readFileSync(path))
    replaceDurably(join(this.#directory, "dictionaries"), path, born)
    return born
  }

  #segmentPath(number: number, extension: "log" | "idx"): string {
    return join(this.#segments, `${String(number).padStart(6, "0")}.${extension}`)
  }

  /** A sealed segment's index, read when it stands and rebuilt by a header
   * scan when it does not — the cache is never the truth. */
  #openSealed(number: number): Sealed {
    const path = this.#segmentPath(number, "log")
    const descriptor = openSync(path, "r")
    const indexPath = this.#segmentPath(number, "idx")
    const standing = existsSync(indexPath) ? SegmentIndex.decode(new Uint8Array(readFileSync(indexPath))) : undefined
    if (standing !== undefined) return { path, descriptor, index: standing }
    const index = SegmentIndex.of(this.#scan(descriptor).located)
    replaceDurably(this.#segments, indexPath, index.encode())
    return { path, descriptor, index }
  }

  /** The active segment opens by a header scan that also settles a torn
   * tail: the frames stop where the length chain leaves the file or the
   * last frame's checksum fails, and the file is cut there. */
  #openActive(number: number): Active {
    const path = this.#segmentPath(number, "log")
    const descriptor = openSync(path, existsSync(path) ? "r+" : "w+")
    const scanned = this.#scan(descriptor)
    if (scanned.size !== fstatSync(descriptor).size) ftruncateSync(descriptor, scanned.size)
    return { number, path, descriptor, size: scanned.size, located: scanned.located }
  }

  #scan(descriptor: number): Readonly<{ located: Map<string, Located>; size: number }> {
    const fileSize = fstatSync(descriptor).size
    const located = new Map<string, Located>()
    const header = new Uint8Array(FRAME_HEADER_BYTES)
    let at = 0
    let last: Located | undefined
    while (at + FRAME_HEADER_BYTES <= fileSize) {
      readSync(descriptor, header, 0, FRAME_HEADER_BYTES, at)
      let read: ReturnType<typeof readFrameHeader>
      try {
        read = readFrameHeader(header, 0)
      } catch {
        // garbage where a header should stand: the "nonsense block added"
        // the OS can leave after a crash — the record ends before it
        break
      }
      if (read === undefined) break
      const length = FRAME_HEADER_BYTES + read.length
      if (at + length > fileSize) break
      last = { offset: at, length }
      located.set(Buffer.from(read.digest).toString("hex"), last)
      at += length
    }
    // the tail frame is the one a crash can leave half-written under a
    // whole header: its checksum decides whether it stands
    if (last !== undefined) {
      const frame = new Uint8Array(last.length)
      readSync(descriptor, frame, 0, last.length, last.offset)
      try {
        readFrame(frame, 0)
      } catch {
        located.delete(Buffer.from(frame.subarray(12, 44)).toString("hex"))
        at = last.offset
      }
    }
    return { located, size: at }
  }

  #seal(): void {
    const index = SegmentIndex.of(this.#active.located)
    replaceDurably(this.#segments, this.#segmentPath(this.#active.number, "idx"), index.encode())
    closeSync(this.#active.descriptor)
    this.#sealed.push({ path: this.#active.path, descriptor: openSync(this.#active.path, "r"), index })
    this.#active = this.#openActive(this.#active.number + 1)
  }

  #bytesAt(descriptor: number, located: Located): Uint8Array {
    const bytes = new Uint8Array(located.length)
    readSync(descriptor, bytes, 0, located.length, located.offset)
    const read = readFrame(bytes, 0)
    if (read === undefined) throw new Error("segment frame is shorter than its index says")
    const { frame } = read
    if (frame.encoding === RAW) return frame.body
    if (frame.encoding === ZSTD) return new Uint8Array(zstdDecompressSync(frame.body, { dictionary: this.#dictionary }))
    throw new Error(`segment frame names an unknown encoding ${frame.encoding}`)
  }
}

/** One epoch's mutable cursor: two slots, each `u32 crc ‖ u64 counter ‖ u8
 * length ‖ address`, written alternately and fsynced — the LMDB meta-page
 * law. A torn write spoils one slot; the other stands; the higher counter
 * among the valid slots is the head. */
class SlotHead implements HeadPort {
  readonly #descriptor: number

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true })
    // never O_APPEND: a slot is written at its own position, and an
    // append-mode descriptor ignores the position and grows the file
    const path = join(directory, "head")
    this.#descriptor = openSync(path, existsSync(path) ? "r+" : "w+")
  }

  read(): Address | undefined {
    return [...this.#slots()].sort((left, right) => Number(right.counter - left.counter))[0]?.address
  }

  write(address: Address): void {
    const counter = (this.#slots().reduce((top, slot) => slot.counter > top ? slot.counter : top, 0n)) + 1n
    const slot = new Uint8Array(SLOT_BYTES)
    const view = new DataView(slot.buffer)
    const text = new TextEncoder().encode(address.value)
    view.setBigUint64(4, counter)
    slot[12] = text.length
    slot.set(text, 13)
    view.setUint32(0, crc32(slot.subarray(4)))
    const at = Number(counter % 2n) * SLOT_BYTES
    let written = 0
    while (written < SLOT_BYTES) written += writeSync(this.#descriptor, slot, written, SLOT_BYTES - written, at + written)
    fsyncSync(this.#descriptor)
  }

  close(): void {
    closeSync(this.#descriptor)
  }

  #slots(): readonly Readonly<{ counter: bigint; address: Address }>[] {
    const bytes = new Uint8Array(2 * SLOT_BYTES)
    const read = readSync(this.#descriptor, bytes, 0, bytes.length, 0)
    const slots: Readonly<{ counter: bigint; address: Address }>[] = []
    for (let at = 0; at + SLOT_BYTES <= read; at += SLOT_BYTES) {
      const slot = bytes.subarray(at, at + SLOT_BYTES)
      const view = new DataView(slot.buffer, slot.byteOffset, SLOT_BYTES)
      if (view.getUint32(0) !== crc32(slot.subarray(4))) continue
      const length = slot[12] as number
      if (length === 0 || 13 + length > SLOT_BYTES) continue
      try {
        slots.push({ counter: view.getBigUint64(4), address: Address.parse(new TextDecoder("utf-8", { fatal: true }).decode(slot.subarray(13, 13 + length))) })
      } catch {
        /* a slot that does not spell an address does not stand */
      }
    }
    return slots
  }
}

const installationIdentity = (directory: string, mint: () => string): string => {
  const path = join(directory, "identity")
  if (!existsSync(path)) installOnce(directory, path, oneLine(mint(), "installation identity"))
  return oneLine(readFileSync(path, "utf8").trim(), "installation identity")
}

export type FileEpochStage = Readonly<{
  memory: Memory
  head: HeadPort
  activate(): void
}>

export type FileEpochsOptions = SegmentStoreOptions

/** The installation's one physical epoch selector and the selected epoch's
 * ByteStorage/HeadPort. Memory continues to see one complete namespace; an
 * activation changes that namespace only after the staged head stands. */
export class FileEpochs implements ByteStorage, HeadPort {
  readonly identity: string
  readonly #directory: string
  readonly #selector: string
  readonly #mintEpoch: () => string
  readonly #options: FileEpochsOptions
  #active: string
  #storage: SegmentStore
  #head: SlotHead

  constructor(directory: string, mintIdentity: () => string, mintEpoch: () => string, options: FileEpochsOptions = {}) {
    this.#directory = directory
    this.#selector = join(directory, "epoch")
    this.#mintEpoch = mintEpoch
    this.#options = options
    mkdirSync(directory, { recursive: true })
    if (existsSync(join(directory, "memory"))) throw new Error(`${directory} rests in the retired pre-epoch layout; move it aside and start fresh`)
    this.identity = installationIdentity(directory, mintIdentity)
    if (!existsSync(this.#selector)) {
      const initial = this.#newEpoch()
      this.#make(initial)
      installOnce(directory, this.#selector, initial)
    }
    this.#active = this.#readSelector()
    const activeDirectory = this.#epochDirectory(this.#active)
    this.#storage = new SegmentStore(activeDirectory, options)
    this.#head = new SlotHead(activeDirectory)
  }

  get active(): string {
    return this.#active
  }

  read(): Address | undefined
  read(address: Address): Uint8Array | undefined
  read(address?: Address): Address | Uint8Array | undefined {
    return address === undefined ? this.#head.read() : this.#storage.read(address)
  }

  write(address: Address): void
  write(address: Address, bytes: Uint8Array, domain: MemoryDomain): void
  write(address: Address, bytes?: Uint8Array, domain?: MemoryDomain): void {
    if (bytes === undefined || domain === undefined) this.#head.write(address)
    else this.#storage.write(address, bytes, domain)
  }

  /** Prepare a disconnected complete namespace. Activation is one-use and
   * refuses unless its head stands and the epoch observed at preparation is
   * still selected. */
  stage(): FileEpochStage {
    const before = this.#active
    const id = this.#newEpoch()
    const directory = this.#make(id)
    const storage = new SegmentStore(directory, this.#options)
    const head = new SlotHead(directory)
    const memory = new Memory(storage)
    let activated = false
    return Object.freeze({
      memory,
      head,
      activate: () => {
        if (activated) throw new Error("epoch stage is already activated")
        if (this.#readSelector() !== before || this.#active !== before) throw new Error("active epoch changed while rotation was prepared")
        if (head.read() === undefined) throw new Error("epoch stage has no selected head")
        replaceDurably(this.#directory, this.#selector, `${id}\n`)
        this.#storage.close()
        this.#head.close()
        this.#active = id
        this.#storage = storage
        this.#head = head
        activated = true
      },
    })
  }

  close(): void {
    this.#storage.close()
    this.#head.close()
  }

  #readSelector(): string {
    return this.#epochName(readFileSync(this.#selector, "utf8").trim())
  }

  #newEpoch(): string {
    return this.#epochName(this.#mintEpoch())
  }

  #epochName(value: string): string {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) throw new Error("epoch identity must contain only lowercase letters, digits, and hyphens")
    return value
  }

  #epochDirectory(id: string): string {
    return join(this.#directory, "epochs", id)
  }

  #make(id: string): string {
    const directory = this.#epochDirectory(id)
    if (existsSync(directory)) throw new Error(`epoch already stands: ${id}`)
    mkdirSync(join(directory, "segments"), { recursive: true })
    return directory
  }
}
