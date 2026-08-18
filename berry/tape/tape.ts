import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "./hash.ts"
import { mintHash, textOfBytes } from "./hash.ts"

/**
 * The tape (§1, §3): one memory, append-only. The write port is inverted —
 * it takes bytes and returns the address; overwriting does not exist as an
 * operation (§12.1). The read port is self-verifying: bytes are re-hashed
 * and compared on the way out. Tape order is machine time (§2.4).
 */
export interface Tape {
  append(bytes: Uint8Array): Hash
  read(hash: Hash): Uint8Array
  scan(after?: Hash): Iterable<Hash>
}

const verify = (hash: Hash, bytes: Uint8Array): Uint8Array => {
  if (mintHash(bytes) !== hash) throw new Error(`tape: bytes no longer hash to ${hash}`)
  return bytes
}

export class MemoryTape implements Tape {
  private readonly held = new Map<string, Uint8Array>()
  private readonly order: Hash[] = []

  append(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    if (!this.held.has(hash)) {
      // identical content collapses into one block — linking never copies
      this.held.set(hash, bytes.slice())
      this.order.push(hash)
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`tape: unknown address ${hash}`)
    return verify(hash, bytes)
  }

  *scan(after?: Hash): Iterable<Hash> {
    let from = 0
    if (after !== undefined) {
      const at = this.order.indexOf(after)
      if (at < 0) throw new Error(`tape: unknown scan point ${after}`)
      from = at + 1
    }
    for (let i = from; i < this.order.length; i++) yield this.order[i] as Hash
  }
}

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
