import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { KeyCustody } from "../../world/secrets.ts"
import { createOnce } from "./sealed-file.ts"

const VERSION = "berry-custody:v1"

/** Custody by a key file, for an operator's own runtime: 32 random bytes in a file only its owner reads, made on first
 * use, wrapping the store's data key under AES-256-GCM bound to the machine's context. It keeps values out of the
 * record, the workspace, a checkpoint and a backup that carries the store but not this file; it is no defence against
 * a root on the same host, which the platform keychain on Desktop and the Cloud's custody on a hosted machine are. */
export class KeyFileCustody implements KeyCustody {
  readonly kind = "key-file"
  readonly #path: string
  #key: Promise<Buffer> | undefined

  constructor(path: string) { this.#path = path }

  #read(): Promise<Buffer> {
    return this.#key ??= (async () => {
      for (;;) {
        try {
          const key = await readFile(this.#path)
          if (key.length !== 32) throw new Error(`${this.#path} holds ${key.length} bytes, not a 32-byte key`)
          return key
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 })
          await createOnce(this.#path, new Uint8Array(randomBytes(32)))
        }
      }
    })().catch(error => { this.#key = undefined; throw error })
  }

  async wrap(key: Uint8Array, context: string): Promise<Uint8Array> {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", await this.#read(), iv)
    cipher.setAAD(Buffer.from(`${VERSION}\0${context}`))
    const sealed = Buffer.concat([cipher.update(key), cipher.final()])
    return new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), sealed]))
  }

  async unwrap(wrapped: Uint8Array, context: string): Promise<Uint8Array> {
    const bytes = Buffer.from(wrapped)
    if (bytes.length < 28) throw new Error("the wrapped key is cut short")
    const decipher = createDecipheriv("aes-256-gcm", await this.#read(), bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(`${VERSION}\0${context}`))
    decipher.setAuthTag(bytes.subarray(12, 28))
    try { return new Uint8Array(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])) } catch {
      throw new Error("the key file does not open this wrapped key: another key file or another machine made it")
    }
  }
}
