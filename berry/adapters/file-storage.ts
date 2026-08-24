import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs"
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
  readonly #directory: string
  readonly #path: string

  constructor(directory: string) {
    this.#directory = directory
    this.#path = join(directory, "head")
    mkdirSync(directory, { recursive: true })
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
    const descriptor = openSync(this.#directory, "r")
    try {
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }
}
