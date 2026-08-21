import { closeSync, createReadStream, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { digestOf, addressOf, addressStream, textOfBytes } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import { verifyRead } from "../tape/tape.ts"
import type { BlobStore } from "../tape/blob-store.ts"

/** The durable medium: one log file for the tape, one file per payload for
 * the blob store — both replayed and verified through the same laws. */

/** The directory entry's durability — the half of §3 both media share:
 * a fsync'd file whose directory entry a power loss dropped is as gone
 * as unwritten bytes. */
const syncDir = (dir: string): void => {
  const fd = openSync(dir, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * The durable tape: one log file, one record per line, each line being the
 * canonical text of the record itself — the log rides THE ONE SERIALIZER
 * (§12.8). Durability is §3's other half, the same promise the blob store
 * keeps: the line fsyncs before append returns — THE TAPE ACTIVATES only
 * what power cannot un-write, and a referencing side that lost its line
 * while the payload survived would reference nothing.
 *
 * The process holds an INDEX, never the log: address → byte position,
 * built by one boot scan and erasable by law (the log alone is the
 * truth). Records read back from the file by position and re-verify at
 * the port, so a tape of any length costs its index, not its bytes.
 */
export class FileTape implements Tape {
  /** address → [offset, size] of the record's line in the log */
  private readonly held = new Map<string, readonly [number, number]>()
  private readonly order: Hash[] = []
  private end = 0
  private readonly fd: number
  private readonly readFd: number

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, "tape.log")
    const standing = existsSync(path)
    this.fd = openSync(path, "a")
    if (!standing) syncDir(dir) // a fresh log's directory entry is durable before its first record
    this.readFd = openSync(path, "r")
    if (standing) {
      // the boot scan: assign each line's address, keep its position, hold
      // no bytes — a torn or duplicated line keeps its first standing
      const log = readFileSync(path)
      let start = 0
      for (let at = 0; at <= log.length; at += 1) {
        if (at !== log.length && log[at] !== 0x0a) continue
        if (at > start) this.index(addressOf(log.subarray(start, at)), start, at - start)
        start = at + 1
      }
      this.end = log.length
    }
  }

  private index(hash: Hash, offset: number, size: number): void {
    if (this.held.has(hash as string)) return // identical content collapses; the first line stands
    this.held.set(hash as string, [offset, size])
    this.order.push(hash)
  }

  append(bytes: Uint8Array): Hash {
    const line = textOfBytes(bytes)
    if (line.includes("\n")) throw new Error("tape: a record is one line")
    const hash = addressOf(bytes)
    if (!this.held.has(hash as string)) {
      writeSync(this.fd, `${line}\n`)
      fsyncSync(this.fd)
      this.index(hash, this.end, bytes.length)
      this.end += bytes.length + 1
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    const at = this.held.get(hash as string)
    if (at === undefined) throw new Error(`tape: unknown address ${hash}`)
    const bytes = new Uint8Array(at[1])
    readSync(this.readFd, bytes, 0, at[1], at[0])
    return verifyRead(hash, bytes)
  }

  scan(): readonly Hash[] {
    return this.order
  }
}

/**
 * One file per payload, named by its digest; a write commits whole or not
 * at all (a uniquely named staging sibling, ONE rename), and writing
 * twice is the same file. Durability is the §3 promise made real: the
 * data flushes before the rename and the directory entry fsyncs after
 * it — a durable tape line naming a payload whose entry a power loss
 * dropped would be a boot brick (the predecessor's own incident class).
 */
export class FileBlobStore implements BlobStore {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }

  private pathOf(hash: Hash): string {
    return join(this.dir, digestOf(hash))
  }

  /** The staging sibling is unique per write — concurrent spillers of
   * one payload never share a half-written file. */
  private staging(): string {
    return join(this.dir, `.staging-${process.pid}-${randomBytes(6).toString("hex")}`)
  }

  /** The claim: one rename takes the digest-named place, and the
   * directory entry becomes durable — one statement for both intakes. */
  private claim(staging: string, path: string): void {
    renameSync(staging, path)
    syncDir(this.dir)
  }

  write(bytes: Uint8Array): Hash {
    const hash = addressOf(bytes)
    const path = this.pathOf(hash)
    if (!existsSync(path)) {
      const staging = this.staging()
      writeFileSync(staging, bytes, { flush: true })
      this.claim(staging, path)
    }
    return hash
  }

  async writeStream(chunks: AsyncIterable<Uint8Array>): Promise<Hash> {
    const hasher = addressStream()
    const staging = this.staging()
    const fd = openSync(staging, "w")
    try {
      for await (const chunk of chunks) {
        hasher.update(chunk)
        writeSync(fd, chunk)
      }
      fsyncSync(fd)
    } catch (error) {
      closeSync(fd)
      unlinkSync(staging) // a torn stream leaves no half-payload behind
      throw error
    }
    closeSync(fd)
    const hash = hasher.digest()
    const path = this.pathOf(hash)
    if (existsSync(path)) unlinkSync(staging) // idempotent write: the first copy stands
    else this.claim(staging, path)
    return hash
  }

  read(hash: Hash): Uint8Array {
    let raw: Buffer
    try {
      raw = readFileSync(this.pathOf(hash))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") throw new Error(`bytes: unknown payload ${hash}`)
      // adapter failures surface by errno code alone — a raw message
      // would carry paths and layout, which stay private adapter detail
      throw new Error(`bytes: storage failed (${code ?? "unknown"})`)
    }
    return verifyRead(hash, new Uint8Array(raw)) // the port serves Uint8Array, never a Buffer subtype
  }

  async *readRange(hash: Hash, start = 0, end?: number): AsyncIterable<Uint8Array> {
    const path = this.pathOf(hash)
    if (!existsSync(path)) throw new Error(`bytes: unknown payload ${hash}`)
    if (end !== undefined && end <= start) return
    const stream = createReadStream(path, { start, ...(end === undefined ? {} : { end: end - 1 }) })
    for await (const chunk of stream) yield new Uint8Array(chunk as Buffer)
  }

  has(hash: Hash): boolean {
    return existsSync(this.pathOf(hash))
  }
}
