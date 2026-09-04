import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { HeadStorage } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { ByteStorage } from "../memory/memory.ts"

const synchronize = (directory: string): void => {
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

  constructor(directory: string) {
    this.#directory = directory
    mkdirSync(directory, { recursive: true })
  }

  read(address: Address): Uint8Array | undefined {
    const path = join(this.#directory, address.toString())
    if (!existsSync(path)) return undefined
    return readFileSync(path)
  }

  write(address: Address, bytes: Uint8Array): void {
    const path = join(this.#directory, address.toString())
    if (existsSync(path)) return
    const staging = temporary(this.#directory)
    writeFileSync(staging, bytes, { flag: "wx", flush: true })
    try {
      linkSync(staging, path)
      synchronize(this.#directory)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    } finally {
      unlinkSync(staging)
    }
  }
}

/** Durable compare-and-swap selection encoded as an append-only chain. */
export class FileHead implements HeadStorage {
  readonly #directory: string
  #current: Address | undefined
  #loaded = false

  constructor(directory: string) {
    this.#directory = join(directory, "heads")
    mkdirSync(this.#directory, { recursive: true })
  }

  read(): Address | undefined {
    let cursor = this.#loaded ? this.#current : undefined
    const seen = new Set<string>()
    for (;;) {
      const name = cursor?.toString() ?? "empty"
      if (seen.has(name)) throw new Error("selected-head chain contains a cycle")
      seen.add(name)
      const path = join(this.#directory, name)
      if (!existsSync(path)) {
        this.#current = cursor
        this.#loaded = true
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
    const staging = temporary(this.#directory)
    writeFileSync(staging, replacement.toString(), { flag: "wx", flush: true })
    try {
      linkSync(staging, join(this.#directory, expected?.toString() ?? "empty"))
      synchronize(this.#directory)
      this.#current = replacement
      this.#loaded = true
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
      throw error
    } finally {
      if (existsSync(staging)) unlinkSync(staging)
    }
  }
}
