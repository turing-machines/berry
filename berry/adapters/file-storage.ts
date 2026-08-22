import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync, writeSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { digestOf, addressOf, textOfBytes } from "../tape/hash.ts"
import type { Medium } from "../tape/tape.ts"
import { verifyRead } from "../tape/tape.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import type { RefStore } from "../processor/ref.ts"

/** The durable media: one log file for the records, one file per leaf for
 * the leaf store — both replayed and verified through the same laws. */

/** The directory entry's durability — the half both media share: a
 * fsync'd file whose directory entry a power loss dropped is as gone as
 * unwritten bytes. */
const syncDir = (dir: string): void => {
  const fd = openSync(dir, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/**
 * The durable record medium: one log file, one record per line, each line
 * being the canonical text of the record itself — the log rides THE ONE
 * SERIALIZER. The line fsyncs before append returns — the tape activates
 * only what power cannot un-write.
 *
 * The process holds an INDEX, never the log: address → byte position,
 * built by one boot scan and erasable by law (the log alone is the truth).
 * The index is not an order and is exposed to nobody (M4): records read
 * back from the file by address and re-verify at the port.
 */
export class FileMedium implements Medium {
  /** address → [offset, size] of the record's line in the log */
  private readonly held = new Map<string, readonly [number, number]>()
  private end = 0
  private readonly fd: number
  private readonly readFd: number

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, "tape.log")
    const exists = existsSync(path)
    this.fd = openSync(path, "a")
    if (!exists) syncDir(dir) // a fresh log's directory entry is durable before its first record
    this.readFd = openSync(path, "r")
    if (exists) {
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

  read(hash: Hash): Uint8Array | undefined {
    const at = this.held.get(hash as string)
    if (at === undefined) return undefined
    const bytes = new Uint8Array(at[1])
    readSync(this.readFd, bytes, 0, at[1], at[0])
    return bytes // raw: the port verifies
  }

  has(hash: Hash): boolean {
    return this.held.has(hash as string)
  }
}

/**
 * One file per leaf, named by its digest; a write commits whole or not at
 * all (a uniquely named staging sibling, ONE rename), and writing twice is
 * the same file. The data flushes before the rename and the directory
 * entry fsyncs after it — a durable descriptor naming a leaf whose entry a
 * power loss dropped would be a boot brick.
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
   * one leaf never share a half-written file. */
  private staging(): string {
    return join(this.dir, `.staging-${process.pid}-${randomBytes(6).toString("hex")}`)
  }

  write(bytes: Uint8Array): Hash {
    const hash = addressOf(bytes)
    const path = this.pathOf(hash)
    if (!existsSync(path)) {
      const staging = this.staging()
      writeFileSync(staging, bytes, { flush: true })
      renameSync(staging, path)
      syncDir(this.dir)
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    let raw: Buffer
    try {
      raw = readFileSync(this.pathOf(hash))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") throw new Error(`bytes: unknown leaf ${hash}`)
      // adapter failures surface by errno code alone — a raw message
      // would carry paths and layout, which stay private adapter detail
      throw new Error(`bytes: storage failed (${code ?? "unknown"})`)
    }
    return verifyRead(hash, new Uint8Array(raw)) // the port serves Uint8Array, never a Buffer subtype
  }

  has(hash: Hash): boolean {
    return existsSync(this.pathOf(hash))
  }
}

/**
 * The durable root (processor/ref.ts): one file beside the tape holding
 * one address — the head that survives a restart. Written whole or not at
 * all: a staging sibling and ONE rename, the directory entry fsync'd after
 * it, so a torn write leaves the previous root standing. An absent file is
 * no root: the machine boots from genesis.
 */
export class FileRef implements RefStore {
  private readonly dir: string
  private readonly path: string

  constructor(dir: string) {
    this.dir = dir
    this.path = join(dir, "head")
    mkdirSync(dir, { recursive: true })
  }

  read(): Hash | undefined {
    if (!existsSync(this.path)) return undefined
    const held = readFileSync(this.path, "utf8").trim()
    return held === "" ? undefined : (held as Hash)
  }

  write(hash: Hash): void {
    const staging = join(this.dir, `.head-${process.pid}-${randomBytes(6).toString("hex")}`)
    writeFileSync(staging, `${hash}\n`, { flush: true })
    renameSync(staging, this.path)
    syncDir(this.dir)
  }
}
