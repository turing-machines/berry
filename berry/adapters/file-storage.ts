import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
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

/** Durable mutable selection of one standing computation head. */
export class FileHead implements HeadStorage {
  readonly #directory: string
  readonly #path: string

  constructor(directory: string) {
    this.#directory = directory
    this.#path = join(directory, "head")
    mkdirSync(directory, { recursive: true })
  }

  read(): Address | undefined {
    if (!existsSync(this.#path)) return undefined
    return Address.parse(readFileSync(this.#path, "utf8"))
  }

  write(head: Address): void {
    const staging = temporary(this.#directory)
    writeFileSync(staging, head.toString(), { flag: "wx", flush: true })
    try {
      renameSync(staging, this.#path)
      synchronize(this.#directory)
    } catch (error) {
      if (existsSync(staging)) unlinkSync(staging)
      throw error
    }
  }
}
