import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import { link, open, readFile, readdir, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { SECRET_NAME, type KeyCustody, type SecretEntry, type SecretStore } from "../../world/secrets.ts"
import { parseJson } from "../../utils/parse-json.cjs"

const SEALED = ".sealed"
const DATA_KEY = "data-key"
const VERSION = "berry-secret:v1"

type Sealed = Readonly<{ entry: SecretEntry; iv: string; tag: string; value: string }>

/** Everything the seal binds besides the value: the version, the machine, the name and where the value may go. A file
 * carried to another name or machine, or an entry whose uses were widened on disk, does not open. */
const additional = (context: string, entry: SecretEntry): Buffer =>
  Buffer.from(`${VERSION}\0${context}\0${entry.name}\0${JSON.stringify(entry.uses)}`)

const flushDirectory = async (directory: string): Promise<void> => {
  const handle = await open(directory, "r")
  try { await handle.sync() } catch { /* Win32 cannot flush a directory; the rename already published whole bytes. */ } finally { await handle.close() }
}

/** Bytes flushed to a temporary name in the file's own directory, never read as a secret: nothing but `.sealed` and the
 * data key is. */
const staged = async (path: string, bytes: Uint8Array | string): Promise<string> => {
  const temporary = `${path}.tmp-${randomBytes(6).toString("hex")}`
  const handle = await open(temporary, "wx", 0o600)
  try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
  return temporary
}

/** A file written whole or not at all: a crash leaves the old value standing. */
export const writeWhole = async (path: string, bytes: Uint8Array | string): Promise<void> => {
  const temporary = await staged(path, bytes)
  try { await rename(temporary, path) } catch (error) { await rm(temporary, { force: true }); throw error }
  await flushDirectory(dirname(path))
}

/** A file made once and never replaced: two writers racing to make it leave the first one's bytes, so a key made
 * twice can never orphan what the first one sealed. Answers whether this call made it. */
export const createOnce = async (path: string, bytes: Uint8Array): Promise<boolean> => {
  const temporary = await staged(path, bytes)
  try { await link(temporary, path); await flushDirectory(dirname(path)); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  } finally { await rm(temporary, { force: true }) }
}

/** A machine's secrets sealed at rest: one file a secret, `<NAME>.sealed`, holding its entry in clear and its value
 * under AES-256-GCM with a data key that exists on disk only wrapped by the key custody. Values are never on disk in
 * clear; the directory stands beside the record, never in the workspace, and a checkpoint of the record carries none of
 * it. The custody decides who can open the store: the platform keychain on Desktop, the Cloud on a hosted machine, a
 * key file for an operator's own runtime. Deleting the data key shreds every value at once. */
export class SealedFileSecrets implements SecretStore {
  readonly vendor = "sealed-file"
  readonly #directory: string
  readonly #custody: KeyCustody
  readonly #context: string
  /** One opening at a time: the data key is read, or made, once per process and held in memory only. */
  #key: Promise<Buffer | undefined> | undefined

  constructor(directory: string, custody: KeyCustody, context: string) {
    this.#directory = directory
    this.#custody = custody
    this.#context = context
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  }

  get directory(): string { return this.#directory }

  async #open(create: boolean): Promise<Buffer | undefined> {
    const path = join(this.#directory, DATA_KEY)
    for (;;) {
      let wrapped: Buffer
      try { wrapped = await readFile(path) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        if (!create) return undefined
        const key = randomBytes(32)
        if (await createOnce(path, await this.#custody.wrap(new Uint8Array(key), this.#context))) return key
        continue
      }
      try { return Buffer.from(await this.#custody.unwrap(new Uint8Array(wrapped), this.#context)) } catch (error) {
        throw new Error(`the ${this.#custody.kind} key custody cannot open this machine's secrets (${(error as Error).message}); no value was read`)
      }
    }
  }

  async #dataKey(create: boolean): Promise<Buffer | undefined> {
    const held = await (this.#key ??= this.#open(create).catch(error => { this.#key = undefined; throw error }))
    if (held === undefined) this.#key = undefined
    return held ?? (create ? this.#dataKey(true) : undefined)
  }

  #path(name: string): string {
    if (!SECRET_NAME.test(name)) throw new Error(`a secret's name is upper snake case: ${JSON.stringify(name)}`)
    return join(this.#directory, `${name}${SEALED}`)
  }

  async #sealed(name: string): Promise<Sealed | undefined> {
    let text: string
    try { text = await readFile(this.#path(name), "utf8") } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
    const held = parseJson(text, { repair: false }) as Sealed
    if (held.entry?.name !== name) throw new Error(`${name}${SEALED} holds another secret's entry: it was moved, and it is not read`)
    return held
  }

  async list(): Promise<readonly SecretEntry[]> {
    const names = (await readdir(this.#directory)).filter(file => file.endsWith(SEALED)).map(file => file.slice(0, -SEALED.length)).filter(name => SECRET_NAME.test(name)).sort()
    const entries: SecretEntry[] = []
    for (const name of names) { const held = await this.#sealed(name); if (held !== undefined) entries.push(held.entry) }
    return entries
  }

  async read(name: string): Promise<string | undefined> {
    const held = await this.#sealed(name)
    if (held === undefined) return undefined
    const key = await this.#dataKey(false)
    if (key === undefined) throw new Error(`${name} is sealed but this store has no data key: its value cannot be read`)
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(held.iv, "base64"))
    decipher.setAAD(additional(this.#context, held.entry))
    decipher.setAuthTag(Buffer.from(held.tag, "base64"))
    try { return Buffer.concat([decipher.update(Buffer.from(held.value, "base64")), decipher.final()]).toString("utf8") } catch {
      throw new Error(`${name}: its seal does not open for this machine, this name and these uses; it was moved or altered on disk, and it is not read`)
    }
  }

  async write(entry: SecretEntry, value: string): Promise<void> {
    const key = (await this.#dataKey(true))!
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", key, iv)
    cipher.setAAD(additional(this.#context, entry))
    const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()])
    const held: Sealed = { entry, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), value: sealed.toString("base64") }
    await writeWhole(this.#path(entry.name), JSON.stringify(held))
  }

  async remove(name: string): Promise<void> { await rm(this.#path(name), { force: true }) }

  /** A use's time rides the entry in clear: the seal binds the name and the uses, never the time, so a use never
   * seals the value again. */
  async touch(name: string, at: string): Promise<void> {
    const held = await this.#sealed(name)
    if (held === undefined) return
    await writeWhole(this.#path(name), JSON.stringify({ ...held, entry: { ...held.entry, used: at } }))
  }
}
