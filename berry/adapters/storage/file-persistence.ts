import { mkdirSync } from "node:fs"
import { open, link, rm, statfs, readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { HeadStorage } from "../../machine.ts"
import type { ByteStorage } from "../../memory/memory.ts"
import type { Address } from "../../memory/address.ts"
import { FileHead, FileStorage } from "./file-storage.ts"

/** One live writer's bounded working bytes and awaited durable selection.
 * Memory stays synchronous; only a completed publication acknowledges durability. */
export class FilePersistence {
  readonly storage: ByteStorage
  readonly heads: HeadStorage
  readonly #directory: string
  readonly #blocks: string
  readonly #head: FileHead
  readonly #pending = new Map<string, Uint8Array>()
  readonly #limit: number
  readonly #reserve: Readonly<{ bytes: number; inodes: number }> | undefined
  #bytes = 0
  #publishing = false
  #failure: unknown

  constructor(directory: string, options: Readonly<{ bufferBytes?: number; reserve?: Readonly<{ bytes: number; inodes: number }> }> = {}) {
    this.#limit = options.bufferBytes ?? 128 * 1024 * 1024
    if (!Number.isSafeInteger(this.#limit) || this.#limit < 1) throw new Error("invalid persistence buffer bound")
    this.#reserve = options.reserve
    this.#directory = directory
    this.#blocks = join(directory, "blocks")
    const disk = new FileStorage(this.#blocks, options.reserve)
    this.#head = new FileHead(directory)
    mkdirSync(join(directory, "heads"), { recursive: true })
    this.storage = {
      read: address => this.#pending.get(address.toString())?.slice() ?? disk.read(address),
      write: (address, bytes) => {
        if (this.#failure) throw this.#failure
        const key = address.toString()
        if (this.#pending.has(key)) return
        if (this.#bytes + bytes.byteLength > this.#limit) throw new Error("persistence buffer capacity exceeded")
        this.#pending.set(key, Uint8Array.from(bytes))
        this.#bytes += bytes.byteLength
      },
    }
    this.heads = { read: () => this.#head.read(), compareExchange: (before, after) => this.#publish(before, after) }
  }

  async #publish(before: Address | undefined, after: Address): Promise<boolean> {
    if (this.#failure) throw this.#failure
    if (this.#publishing) throw new Error("persistence already has an active publisher")
    this.#publishing = true
    try {
      const current = this.#head.read()
      if (before === undefined ? current !== undefined : !current?.equals(before)) return false
      const pending = [...this.#pending]
      for (const [name, bytes] of pending) {
        if (this.#reserve) {
          const space = await statfs(this.#blocks, { bigint: true })
          if (space.bfree * space.bsize < BigInt(bytes.byteLength + this.#reserve.bytes) || space.ffree <= BigInt(this.#reserve.inodes)) {
            throw Object.assign(new Error("storage_capacity_exhausted"), { code: "ENOSPC" })
          }
        }
        if (!await this.#link(this.#blocks, name, bytes) && !Buffer.from(bytes).equals(await readFile(join(this.#blocks, name)))) {
          throw new Error("different bytes occupy a pending block address")
        }
      }
      await this.#sync(this.#blocks)
      for (const [name, bytes] of pending) { this.#pending.delete(name); this.#bytes -= bytes.byteLength }
      if (current?.equals(after)) return true
      if (!await this.#link(join(this.#directory, "heads"), before?.toString() ?? "empty", Buffer.from(after.toString()))) return false
      await this.#sync(join(this.#directory, "heads"))
      await this.#sync(this.#directory)
      return true
    } catch (error) { this.#failure = error; throw error }
    finally { this.#publishing = false }
  }

  async #link(directory: string, name: string, bytes: Uint8Array): Promise<boolean> {
    const temporary = join(directory, `.writing-${process.pid}-${randomUUID()}`)
    const file = await open(temporary, "wx", 0o600)
    try {
      await file.writeFile(bytes)
      await file.sync()
      try { await link(temporary, join(directory, name)); return true }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return false; throw error }
    } finally { try { await file.close() } finally { await rm(temporary, { force: true }) } }
  }

  async #sync(directory: string): Promise<void> {
    if (process.platform === "win32") return
    const file = await open(directory, "r")
    try { await file.sync() } finally { await file.close() }
  }
}
