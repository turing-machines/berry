import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, statfsSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { HeadStorage } from "../../machine.ts"
import { Address } from "../../memory/address.ts"
import type { ByteStorage } from "../../memory/memory.ts"

const synchronize = (directory: string): void => {
  // Win32 does not expose POSIX directory fsync through Node. File bytes are
  // flushed before the atomic hard-link publication on every platform.
  if (process.platform === "win32") return
  const descriptor = openSync(directory, "r")
  try {
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

const temporary = (directory: string): string => join(directory, `.writing-${process.pid}-${randomBytes(8).toString("hex")}`)

/** Durable immutable bytes keyed only by their Address. */
export class FileStorage implements ByteStorage {
  readonly #directory: string
  readonly #reserve: Readonly<{ bytes: number; inodes: number }> | undefined

  constructor(directory: string, reserve?: Readonly<{ bytes: number; inodes: number }>) {
    if (reserve && ![reserve.bytes, reserve.inodes].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("invalid filesystem reserve")
    this.#directory = directory
    this.#reserve = reserve && Object.freeze({ ...reserve })
    mkdirSync(directory, { recursive: true })
  }

  read(address: Address): Uint8Array | undefined {
    const path = join(this.#directory, address.toString())
    try { return readFileSync(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
  }

  write(address: Address, bytes: Uint8Array): void {
    const path = join(this.#directory, address.toString())
    if (existsSync(path)) return
    if (this.#reserve) {
      const space = statfsSync(this.#directory, { bigint: true })
      if (space.bfree * space.bsize < BigInt(bytes.byteLength + this.#reserve.bytes) || space.ffree <= BigInt(this.#reserve.inodes)) {
        throw Object.assign(new Error("storage_capacity_exhausted"), { code: "ENOSPC" })
      }
    }
    const staging = temporary(this.#directory)
    const descriptor = openSync(staging, "wx")
    try {
      writeFileSync(descriptor, bytes)
      fsyncSync(descriptor)
      try { linkSync(staging, path); synchronize(this.#directory) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
    } finally {
      closeSync(descriptor)
      if (existsSync(staging)) unlinkSync(staging)
    }
  }
}

/** Durable compare-and-swap selection encoded as an append-only chain. */
export class FileHead implements HeadStorage {
  readonly #directory: string
  #current: Address | undefined

  constructor(directory: string) {
    this.#directory = join(directory, "heads")
  }

  read(): Address | undefined {
    let cursor = this.#current
    const seen = new Set<string>()
    for (;;) {
      const name = cursor?.toString() ?? "empty"
      if (seen.has(name)) throw new Error("selected-head chain contains a cycle")
      seen.add(name)
      const path = join(this.#directory, name)
      if (!existsSync(path)) {
        this.#current = cursor
        return cursor
      }
      cursor = Address.parse(readFileSync(path, "utf8"))
    }
  }

  compareExchange(expected: Address | undefined, replacement: Address): boolean {
    const current = this.read()
    const equal = expected === undefined ? current === undefined : current?.equals(expected) === true
    if (!equal) return false
    if (current?.equals(replacement) === true) return true
    mkdirSync(this.#directory, { recursive: true })
    const staging = temporary(this.#directory)
    const descriptor = openSync(staging, "wx")
    try {
      writeFileSync(descriptor, replacement.toString())
      fsyncSync(descriptor)
      try {
        linkSync(staging, join(this.#directory, expected?.toString() ?? "empty"))
        synchronize(this.#directory)
        this.#current = replacement
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
        throw error
      }
    } finally {
      closeSync(descriptor)
      if (existsSync(staging)) unlinkSync(staging)
    }
  }
}
