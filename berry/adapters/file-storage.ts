import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { mintHash, textOfBytes } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import { verifyServed } from "../tape/tape.ts"
import type { Bytes } from "../tape/bytes.ts"
import { MemoryTape } from "./memory-storage.ts"

/** The durable medium: one log file for the tape, one file per payload for
 * the byte plane — both replayed and verified through the same laws. */

/**
 * The durable tape: one log file, one record per line, each line being the
 * canonical text of the record itself — the log rides THE ONE SERIALIZER
 * (§12.8). Reopen replays every line through the same verifying reader.
 */
export class FileTape implements Tape {
  private readonly memory = new MemoryTape()
  private readonly seen = new Set<string>()
  private readonly path: string

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true })
    this.path = join(dir, "tape.log")
    if (existsSync(this.path)) {
      const encode = new TextEncoder()
      for (const line of readFileSync(this.path, "utf8").split("\n")) {
        if (line === "") continue
        this.seen.add(this.memory.append(encode.encode(line)) as string)
      }
    }
  }

  append(bytes: Uint8Array): Hash {
    const line = textOfBytes(bytes)
    if (line.includes("\n")) throw new Error("tape: a record is one line")
    const hash = this.memory.append(bytes)
    if (!this.seen.has(hash as string)) {
      this.seen.add(hash as string)
      appendFileSync(this.path, `${line}\n`, "utf8")
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    return this.memory.read(hash)
  }

  scan(after?: Hash): Iterable<Hash> {
    return this.memory.scan(after)
  }
}

/** One file per payload, named by its digest; a write lands whole or not
 * at all (temp + rename), and landing twice is the same file. */
export class FileBytes implements Bytes {
  private readonly dir: string

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }

  private pathOf(hash: Hash): string {
    return join(this.dir, (hash as string).slice("sha256:".length))
  }

  write(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    const path = this.pathOf(hash)
    if (!existsSync(path)) {
      const staging = `${path}.landing`
      writeFileSync(staging, bytes)
      renameSync(staging, path)
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    const path = this.pathOf(hash)
    if (!existsSync(path)) throw new Error(`bytes: unknown payload ${hash}`)
    return verifyServed(hash, new Uint8Array(readFileSync(path))) // the port serves Uint8Array, never a Buffer subtype
  }

  has(hash: Hash): boolean {
    return existsSync(this.pathOf(hash))
  }
}
