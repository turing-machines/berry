import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { Address, ADDRESS_BYTES } from "../../machine/history/address.ts"
import { Block } from "../../machine/history/block.ts"
import { canonicalBytes, canonicalOrUndefined, canonicalText, isJsonObject, parseCanonicalText, type Json } from "../../machine/history/canonical.ts"
import type { HistoryStore } from "../../machine/history/store.ts"

type Location = Readonly<{ file: string; offset: number; length: number; form: "line" | "pack" }>
type Tail = { name: string; fd: number; size: number }
export type FileStoreLimits = Readonly<{ segmentBytes: number; packBytes: number }>
export type FileStoreOptions = Readonly<{ limits?: FileStoreLimits; mode?: "writer" | "reader" }>

/** The store's writer lost its lease to a newer writer; it must stop writing. */
export class WriterFenced extends Error {}

const SEGMENTS = "segments"
const PACKS = "packs"
const WRITER = "writer"
const NEWLINE = 0x0a
const PACK_HEADER = ADDRESS_BYTES + 4
const DEFAULT_LIMITS: FileStoreLimits = { segmentBytes: 64 * 1024 * 1024, packBytes: 256 * 1024 * 1024 }
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })

const numbered = (at: number, suffix: string): string => `${String(at).padStart(6, "0")}${suffix}`
const files = (dir: string, suffix: string): string[] => readdirSync(dir).filter(name => /^\d{6}/.test(name) && name.endsWith(suffix)).sort()

/** One block of canonical JSON data as one readable line, or undefined when its data is anything else. */
const lineOf = (block: Block, commit: boolean): string | undefined => {
  const data = canonicalOrUndefined(block.data())
  if (data === undefined) return undefined
  const line: { [key: string]: Json } = { address: block.address.toString(), edges: block.edges.map(edge => edge.toString()), data }
  if (commit) line["commit"] = true
  return `${canonicalText(line)}\n`
}

/** The block a line holds, checked against the address the line names. */
const blockOfLine = (text: string): { block: Block; commit: boolean } => {
  const line = parseCanonicalText(text)
  if (!isJsonObject(line) || typeof line["address"] !== "string" || !Array.isArray(line["edges"]) || !("data" in line)) throw new Error("a segment line is malformed")
  const edges = line["edges"].map((edge: Json) => {
    if (typeof edge !== "string") throw new Error("a segment line's edge is not an address")
    return Address.parse(edge)
  })
  const block = new Block(canonicalBytes(line["data"]!), edges)
  if (block.address.toString() !== line["address"]) throw new Error(`a segment line does not stand at its address ${line["address"]}`)
  return { block, commit: line["commit"] === true }
}

/** The line between offset and end as a checked block, or undefined when it is cut, altered or malformed. */
const entryAt = (bytes: Uint8Array, offset: number, end: number): { block: Block; commit: boolean } | undefined => {
  try {
    return blockOfLine(decoder.decode(bytes.subarray(offset, end)))
  } catch {
    return undefined
  }
}

/** Whether any intact commit line stands after a damaged position: then the damage is not a torn tail. */
const commitAfter = (bytes: Uint8Array, damage: number): boolean => {
  let offset = bytes.indexOf(NEWLINE, damage)
  while (offset !== -1 && offset + 1 < bytes.length) {
    const end = bytes.indexOf(NEWLINE, offset + 1)
    if (end === -1) return false
    if (entryAt(bytes, offset + 1, end)?.commit === true) return true
    offset = end
  }
  return false
}

/** The writer generation standing in the store: 0 when no writer ever opened it. */
const currentGeneration = (root: string): number => {
  const path = join(root, WRITER)
  if (!existsSync(path)) return 0
  const value = parseCanonicalText(readFileSync(path, "utf8"))
  if (!isJsonObject(value) || typeof value["generation"] !== "number" || !Number.isSafeInteger(value["generation"])) throw new Error("the history's writer file is malformed")
  return value["generation"]
}

/** Takes the next writer generation, replacing the file whole so a crash never leaves half of it. */
const claimGeneration = (root: string): number => {
  const generation = currentGeneration(root) + 1
  const temporary = join(root, `${WRITER}.${process.pid}.tmp`)
  writeFileSync(temporary, canonicalText({ generation }))
  const fd = openSync(temporary, "r")
  try { fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(temporary, join(root, WRITER))
  syncDirectory(root)
  return generation
}

const syncDirectory = (dir: string): void => {
  const fd = openSync(dir, "r")
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

/** The history on files and hashing alone. Canonical JSON blocks (events, commits) are readable lines in
 * append-only segments, in commit order; every other block sits in an append-only pack under its address.
 * On open, a torn tail after the last complete commit is cut back; damage before a later commit is a fault.
 * One writer at a time: opening as a writer takes the next writer generation, which fences out the previous
 * writer at its next write. A reader takes no generation and never writes or cuts. */
export class FileStore implements HistoryStore {
  readonly #root: string
  readonly #limits: FileStoreLimits
  readonly #generation: number | undefined
  readonly #locations = new Map<string, Location>()
  #tip: Address | undefined
  #segment: Tail | undefined
  #pack: Tail | undefined

  private constructor(root: string, limits: FileStoreLimits, generation: number | undefined) {
    this.#root = root
    this.#limits = limits
    this.#generation = generation
  }

  static open(root: string, options: FileStoreOptions = {}): FileStore {
    const writer = (options.mode ?? "writer") === "writer"
    if (writer) for (const dir of [root, join(root, SEGMENTS), join(root, PACKS)]) mkdirSync(dir, { recursive: true })
    else if (!existsSync(join(root, SEGMENTS))) throw new Error(`no history at ${root}`)
    const store = new FileStore(root, options.limits ?? DEFAULT_LIMITS, writer ? claimGeneration(root) : undefined)
    store.#loadPacks()
    store.#loadSegments()
    return store
  }

  tip(): Address | undefined {
    return this.#tip
  }

  read(address: Address): Uint8Array | undefined {
    const location = this.#locations.get(address.toString())
    if (location === undefined) return undefined
    const bytes = new Uint8Array(location.length)
    const fd = openSync(join(this.#root, location.form === "line" ? SEGMENTS : PACKS, location.file), "r")
    try {
      readSync(fd, bytes, 0, location.length, location.offset)
    } finally {
      closeSync(fd)
    }
    return location.form === "pack" ? bytes : blockOfLine(decoder.decode(bytes)).block.bytes()
  }

  write(expected: Address | undefined, blocks: readonly Block[], commit: Block): boolean {
    if (this.#generation === undefined) throw new Error("a reader never writes")
    if (currentGeneration(this.#root) !== this.#generation) throw new WriterFenced("this store lost its writer lease to a newer writer")
    if (!Address.same(expected, this.#tip)) return false
    const commitLine = lineOf(commit, true)
    if (commitLine === undefined) throw new Error("a commit's data is not canonical JSON")
    const lines: { block: Block; text: string }[] = []
    const packed: Block[] = []
    const written = new Set<string>()
    for (const block of blocks) {
      const key = block.address.toString()
      if (this.#locations.has(key) || written.has(key)) continue
      written.add(key)
      const text = lineOf(block, false)
      if (text === undefined) packed.push(block)
      else lines.push({ block, text })
    }
    if (packed.length > 0) this.#appendPack(packed)
    this.#appendLines([...lines, { block: commit, text: commitLine }])
    // A newer writer that arrived during this write may never see this commit on its spine: its outcome is unknown.
    if (currentGeneration(this.#root) !== this.#generation) throw new WriterFenced("this store lost its writer lease during a commit; the commit's outcome is unknown")
    this.#tip = commit.address
    return true
  }

  *addresses(): Iterable<Address> {
    for (const key of this.#locations.keys()) yield Address.parse(key)
  }

  close(): void {
    for (const tail of [this.#segment, this.#pack]) if (tail !== undefined) closeSync(tail.fd)
    this.#segment = undefined
    this.#pack = undefined
  }

  // Packs are fsynced before the lines that may name their blocks are written: blocks durable before the commit.
  #appendPack(blocks: readonly Block[]): void {
    const entries = blocks.map(block => {
      const bytes = block.bytes()
      const entry = new Uint8Array(PACK_HEADER + bytes.length)
      entry.set(block.address.bytes(), 0)
      new DataView(entry.buffer).setUint32(ADDRESS_BYTES, bytes.length)
      entry.set(bytes, PACK_HEADER)
      return { block, entry }
    })
    const size = entries.reduce((sum, { entry }) => sum + entry.length, 0)
    const tail = this.#pack = this.#rotate(this.#pack, PACKS, ".pack", this.#limits.packBytes, size)
    const buffer = new Uint8Array(size)
    let offset = 0
    for (const { block, entry } of entries) {
      buffer.set(entry, offset)
      this.#locations.set(block.address.toString(), { file: tail.name, offset: tail.size + offset + PACK_HEADER, length: entry.length - PACK_HEADER, form: "pack" })
      offset += entry.length
    }
    writeSync(tail.fd, buffer)
    fsyncSync(tail.fd)
    tail.size += size
  }

  // One write and one fsync per commit: a torn write can only leave an incomplete tail, which open cuts back.
  #appendLines(lines: readonly { block: Block; text: string }[]): void {
    const encoded = lines.map(({ block, text }) => ({ block, bytes: encoder.encode(text) }))
    const size = encoded.reduce((sum, { bytes }) => sum + bytes.length, 0)
    const tail = this.#segment = this.#rotate(this.#segment, SEGMENTS, ".jsonl", this.#limits.segmentBytes, size)
    const buffer = new Uint8Array(size)
    let offset = 0
    for (const { block, bytes } of encoded) {
      buffer.set(bytes, offset)
      this.#locations.set(block.address.toString(), { file: tail.name, offset: tail.size + offset, length: bytes.length - 1, form: "line" })
      offset += bytes.length
    }
    writeSync(tail.fd, buffer)
    fsyncSync(tail.fd)
    tail.size += size
  }

  // A file is rotated only between transactions, so every segment starts on a commit boundary.
  #rotate(tail: Tail | undefined, dir: string, suffix: string, limit: number, incoming: number): Tail {
    if (tail !== undefined && (tail.size === 0 || tail.size + incoming <= limit)) return tail
    if (tail !== undefined) closeSync(tail.fd)
    const next = tail === undefined ? 1 : Number.parseInt(tail.name, 10) + 1
    const name = numbered(next, suffix)
    const fd = openSync(join(this.#root, dir, name), "a")
    syncDirectory(join(this.#root, dir))
    return { name, fd, size: 0 }
  }

  #loadPacks(): void {
    const dir = join(this.#root, PACKS)
    const names = files(dir, ".pack")
    for (const [index, name] of names.entries()) {
      const bytes = readFileSync(join(dir, name))
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      let offset = 0
      while (offset < bytes.length) {
        const complete = offset + PACK_HEADER <= bytes.length && offset + PACK_HEADER + view.getUint32(offset + ADDRESS_BYTES) <= bytes.length
        const address = complete ? new Address(bytes.subarray(offset, offset + ADDRESS_BYTES)) : undefined
        const length = complete ? view.getUint32(offset + ADDRESS_BYTES) : 0
        const valid = address !== undefined && Block.decode(bytes.subarray(offset + PACK_HEADER, offset + PACK_HEADER + length)).address.equals(address)
        if (!valid) {
          // Only the last pack can hold an entry cut by a crash; nothing committed can name it yet.
          if (index !== names.length - 1) throw new Error(`history pack ${name} is damaged at byte ${offset}`)
          this.#cut(dir, name, offset)
          break
        }
        this.#locations.set(address.toString(), { file: name, offset: offset + PACK_HEADER, length, form: "pack" })
        offset += PACK_HEADER + length
      }
      if (index === names.length - 1 && this.#generation !== undefined) this.#pack = { name, fd: openSync(join(dir, name), "a"), size: Math.min(offset, bytes.length) }
    }
  }

  #loadSegments(): void {
    const dir = join(this.#root, SEGMENTS)
    const names = files(dir, ".jsonl")
    for (const [index, name] of names.entries()) {
      const bytes = readFileSync(join(dir, name))
      const last = index === names.length - 1
      let offset = 0
      let committedEnd = 0
      const pending = new Map<string, Location>()
      let damage: number | undefined
      while (offset < bytes.length) {
        const end = bytes.indexOf(NEWLINE, offset)
        const entry = end === -1 ? undefined : entryAt(bytes, offset, end)
        if (entry === undefined) { damage = offset; break }
        if (entry.commit) {
          // An intact commit naming an absent block is damage behind it, never a torn tail.
          const absent = entry.block.edges.find(edge => !this.#locations.has(edge.toString()) && !pending.has(edge.toString()))
          if (absent !== undefined) throw new Error(`history segment ${name}: commit ${entry.block.address} names absent block ${absent}`)
        }
        pending.set(entry.block.address.toString(), { file: name, offset, length: end - offset, form: "line" })
        offset = end + 1
        if (entry.commit) {
          for (const [key, location] of pending) this.#locations.set(key, location)
          pending.clear()
          committedEnd = offset
          this.#tip = entry.block.address
        }
      }
      if (damage !== undefined && (!last || commitAfter(bytes, damage))) throw new Error(`history segment ${name} is damaged at byte ${damage}`)
      if (damage !== undefined || pending.size > 0) {
        // Only the last segment can end in a cut or uncommitted batch; it is discarded back to the last commit.
        if (!last) throw new Error(`history segment ${name} ends without a commit`)
        this.#cut(dir, name, committedEnd)
      }
      if (last && this.#generation !== undefined) this.#segment = { name, fd: openSync(join(dir, name), "a"), size: committedEnd }
    }
  }

  // Only the writer cuts: a reader leaves the tail for the writer, and indexes only what is committed.
  #cut(dir: string, name: string, size: number): void {
    if (this.#generation === undefined) return
    const fd = openSync(join(dir, name), "r+")
    try {
      ftruncateSync(fd, size)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }
}
