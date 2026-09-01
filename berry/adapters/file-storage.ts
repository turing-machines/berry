import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import { Address } from "../memory/address.ts"
import { Memory, type ByteStorage } from "../memory/memory.ts"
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

const oneLine = (value: string, name: string): string => {
  if (value === "" || /[\r\n]/.test(value)) throw new Error(`${name} must be one non-empty line`)
  return value
}

/** Create one installation fact without replacing a winner chosen by another
 * opener. The hard-link is the atomic create; the staging file is never the
 * authority. */
const installOnce = (directory: string, path: string, value: string): void => {
  const staging = stagingPath(directory)
  writeFileSync(staging, `${value}\n`, { flush: true })
  try {
    linkSync(staging, path)
    syncDirectory(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  } finally {
    unlinkSync(staging)
  }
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

  #path(address: Address): string {
    return join(this.#directory, address.digest)
  }
}

/** One epoch's mutable cursor. Installation identity deliberately does not
 * live here: epochs come and go while the installation remains the same. */
class FileHead implements HeadPort {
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
    replaceDurably(this.#directory, this.#path, `${address.value}\n`)
  }
}

const installationIdentity = (directory: string, mint: () => string): string => {
  const path = join(directory, "identity")
  if (!existsSync(path)) installOnce(directory, path, oneLine(mint(), "installation identity"))
  return oneLine(readFileSync(path, "utf8").trim(), "installation identity")
}

/** The one durable mutable root outside content-addressed memory. */
export class FileRoot implements HeadPort {
  readonly identity: string
  readonly #head: FileHead

  constructor(directory: string, mintIdentity: () => string) {
    mkdirSync(directory, { recursive: true })
    this.#head = new FileHead(directory)
    this.identity = installationIdentity(directory, mintIdentity)
  }

  read(): Address | undefined {
    return this.#head.read()
  }

  write(address: Address): void {
    this.#head.write(address)
  }
}

export type FileEpochStage = Readonly<{
  id: string
  memory: Memory
  head: HeadPort
  activate(): void
}>

/** The installation's one physical epoch selector and the selected epoch's
 * ByteStorage/HeadPort. Memory continues to see one complete namespace; an
 * activation changes that namespace only after the staged head stands. */
export class FileEpochs implements ByteStorage, HeadPort {
  readonly identity: string
  readonly #directory: string
  readonly #selector: string
  readonly #mintEpoch: () => string
  #active: string
  #storage: FileStorage
  #head: FileHead

  constructor(directory: string, mintIdentity: () => string, mintEpoch: () => string) {
    this.#directory = directory
    this.#selector = join(directory, "epoch")
    this.#mintEpoch = mintEpoch
    mkdirSync(directory, { recursive: true })
    this.identity = installationIdentity(directory, mintIdentity)

    if (!existsSync(this.#selector)) {
      const legacy = existsSync(join(directory, "memory")) || existsSync(join(directory, "head"))
      const initial = legacy ? "legacy" : this.#newEpoch()
      if (!legacy) this.#make(initial)
      installOnce(directory, this.#selector, initial)
    }
    this.#active = this.#readSelector()
    const activeDirectory = this.#epochDirectory(this.#active)
    this.#storage = new FileStorage(join(activeDirectory, "memory"))
    this.#head = new FileHead(activeDirectory)
  }

  get active(): string {
    return this.#active
  }

  read(): Address | undefined
  read(address: Address): Uint8Array | undefined
  read(address?: Address): Address | Uint8Array | undefined {
    return address === undefined ? this.#head.read() : this.#storage.read(address)
  }

  write(address: Address): void
  write(address: Address, bytes: Uint8Array): void
  write(address: Address, bytes?: Uint8Array): void {
    if (bytes === undefined) this.#head.write(address)
    else this.#storage.write(address, bytes)
  }

  /** Prepare a disconnected complete namespace. Activation is one-use and
   * refuses unless its head stands and the epoch observed at preparation is
   * still selected. */
  stage(): FileEpochStage {
    const before = this.#active
    const id = this.#newEpoch()
    const directory = this.#make(id)
    const storage = new FileStorage(join(directory, "memory"))
    const head = new FileHead(directory)
    const memory = new Memory(storage)
    let activated = false
    return Object.freeze({
      id,
      memory,
      head,
      activate: () => {
        if (activated) throw new Error("epoch stage is already activated")
        if (this.#readSelector() !== before || this.#active !== before) throw new Error("active epoch changed while rotation was prepared")
        if (head.read() === undefined) throw new Error("epoch stage has no selected head")
        replaceDurably(this.#directory, this.#selector, `${id}\n`)
        this.#active = id
        this.#storage = storage
        this.#head = head
        activated = true
      },
    })
  }

  #readSelector(): string {
    return this.#epochName(readFileSync(this.#selector, "utf8").trim())
  }

  #newEpoch(): string {
    const id = this.#epochName(this.#mintEpoch())
    if (id === "legacy") throw new Error("legacy is reserved for a pre-epoch installation")
    return id
  }

  #epochName(value: string): string {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) throw new Error("epoch identity must contain only lowercase letters, digits, and hyphens")
    return value
  }

  #epochDirectory(id: string): string {
    return id === "legacy" ? this.#directory : join(this.#directory, "epochs", id)
  }

  #make(id: string): string {
    const directory = this.#epochDirectory(id)
    if (existsSync(directory)) throw new Error(`epoch already stands: ${id}`)
    mkdirSync(join(directory, "memory"), { recursive: true })
    return directory
  }
}
