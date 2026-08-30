import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { Address } from "../memory/address.ts"
import type { ByteStorage } from "../memory/memory.ts"
import type { HeadPort } from "../processor/port.ts"

/** The one durable-write law beside content-addressed memory: staged
 * bytes, an atomic rename, and the directory entry fsynced. */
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

/** Durable physical bytes. Merkle laws remain owned by Memory. */
export class FileStorage implements ByteStorage {
  readonly #directory: string

  constructor(directory: string) {
    this.#directory = directory
    mkdirSync(directory, { recursive: true })
  }

  read(address: Address): Uint8Array | undefined {
    try {
      return new Uint8Array(readFileSync(this.#path(address)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
  }

  write(address: Address, bytes: Uint8Array): void {
    const path = this.#path(address)
    if (existsSync(path)) return
    replaceDurably(this.#directory, path, bytes)
  }

  *list(): Iterable<Address> {
    for (const name of readdirSync(this.#directory)) {
      if (/^[0-9a-f]{64}$/.test(name)) yield Address.parse(`sha256:${name}`)
    }
  }

  #path(address: Address): string {
    return join(this.#directory, address.digest)
  }
}

/** The one durable mutable root outside content-addressed memory. */
export class FileRoot implements HeadPort {
  readonly identity: string
  readonly #directory: string
  readonly #path: string

  constructor(directory: string, mintIdentity: () => string) {
    this.#directory = directory
    this.#path = join(directory, "head")
    mkdirSync(directory, { recursive: true })
    this.identity = this.#identity(mintIdentity)
  }

  read(): Address | undefined {
    if (!existsSync(this.#path)) return undefined
    const value = readFileSync(this.#path, "utf8").trim()
    return value === "" ? undefined : Address.parse(value)
  }

  write(address: Address): void {
    replaceDurably(this.#directory, this.#path, `${address.value}\n`)
  }

  /** Nominal installation identity lives beside the mutable cursor, never
   * inside content-addressed memory (§11). Exclusive creation makes two
   * concurrent openers observe the same atom. */
  #identity(mint: () => string): string {
    // one law over both sources — the minted value and the standing file
    const oneLine = (value: string): string => {
      if (value === "" || /[\r\n]/.test(value)) throw new Error("installation identity must be one non-empty line")
      return value
    }
    const path = join(this.#directory, "identity")
    if (!existsSync(path)) {
      const value = oneLine(mint())
      const staging = stagingPath(this.#directory)
      writeFileSync(staging, `${value}\n`, { flush: true })
      try {
        linkSync(staging, path)
        syncDirectory(this.#directory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      } finally {
        unlinkSync(staging)
      }
    }
    return oneLine(readFileSync(path, "utf8").trim())
  }
}
