import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { Address } from "../memory/address.ts"
import type { ByteStorage } from "../memory/memory.ts"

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
    this.#replace(path, bytes)
  }

  has(address: Address): boolean {
    return existsSync(this.#path(address))
  }

  #path(address: Address): string {
    return join(this.#directory, address.digest)
  }

  #replace(path: string, bytes: Uint8Array | string): void {
    const staging = join(this.#directory, `.staging-${process.pid}-${randomBytes(6).toString("hex")}`)
    writeFileSync(staging, bytes, { flush: true })
    renameSync(staging, path)
    const descriptor = openSync(this.#directory, "r")
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}

/** The one durable mutable root outside content-addressed memory. */
export class FileRoot {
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
    const staging = join(this.#directory, `.head-${process.pid}-${randomBytes(6).toString("hex")}`)
    writeFileSync(staging, `${address.value}\n`, { flush: true })
    renameSync(staging, this.#path)
    this.#syncDirectory()
  }

  /** Nominal installation identity lives beside the mutable cursor, never
   * inside content-addressed memory (§11). Exclusive creation makes two
   * concurrent openers observe the same atom. */
  #identity(mint: () => string): string {
    const path = join(this.#directory, "identity")
    if (!existsSync(path)) {
      const value = mint()
      if (value === "" || /[\r\n]/.test(value)) throw new Error("installation identity must be one non-empty line")
      const staging = join(this.#directory, `.identity-${process.pid}-${randomBytes(6).toString("hex")}`)
      writeFileSync(staging, `${value}\n`, { flush: true })
      try {
        linkSync(staging, path)
        this.#syncDirectory()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      } finally {
        unlinkSync(staging)
      }
    }
    const value = readFileSync(path, "utf8").trim()
    if (value === "" || /[\r\n]/.test(value)) throw new Error("installation identity must be one non-empty line")
    return value
  }

  #syncDirectory(): void {
    const descriptor = openSync(this.#directory, "r")
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}
