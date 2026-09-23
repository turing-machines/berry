const fs = require("node:fs")
const path = require("node:path")
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto")

const AAD = "berry-desktop-custody:v1"
const UNAVAILABLE = "this system has no keychain for keys: Berry keeps no key it cannot seal"

/** The custody of the local machine's data key: a 32-byte key of the shell's own, sealed by the platform keychain
 * (safeStorage: DPAPI on Windows, the Keychain on macOS, libsecret on Linux), which wraps and unwraps the runtime's data
 * key under AES-256-GCM bound to the machine's context. The runtime never holds this key: it asks over its IPC and
 * gets its data key back. A system without a keychain, or one whose only store is "basic_text", is refused: a key in a
 * file anyone on the machine reads is no custody. */
class DesktopKeyCustody {
  #file
  #storage
  #key
  constructor(file, storage) { this.#file = file; this.#storage = storage }

  get available() {
    return this.#storage.isEncryptionAvailable() && this.#storage.getSelectedStorageBackend?.() !== "basic_text"
  }

  #read() {
    if (this.#key) return this.#key
    if (!this.available) throw new Error(UNAVAILABLE)
    if (!fs.existsSync(this.#file)) {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      const next = `${this.#file}.next-${randomBytes(6).toString("hex")}`
      fs.writeFileSync(next, this.#storage.encryptString(randomBytes(32).toString("base64")), { mode: 0o600, flag: "wx" })
      // Made once: a second shell racing to make it keeps the first one's key, so no data key is orphaned.
      try { fs.linkSync(next, this.#file) } catch (error) { if (error.code !== "EEXIST") throw error } finally { fs.rmSync(next, { force: true }) }
    }
    const key = Buffer.from(this.#storage.decryptString(fs.readFileSync(this.#file)), "base64")
    if (key.length !== 32) throw new Error("the keychain returned no 32-byte key for this machine's custody")
    return this.#key = key
  }

  wrap(bytes, context) {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.#read(), iv)
    cipher.setAAD(Buffer.from(`${AAD}\0${context}`))
    const sealed = Buffer.concat([cipher.update(bytes), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), sealed])
  }

  unwrap(wrapped, context) {
    if (wrapped.length < 28) throw new Error("the wrapped key is cut short")
    const decipher = createDecipheriv("aes-256-gcm", this.#read(), wrapped.subarray(0, 12))
    decipher.setAAD(Buffer.from(`${AAD}\0${context}`))
    decipher.setAuthTag(wrapped.subarray(12, 28))
    try { return Buffer.concat([decipher.update(wrapped.subarray(28)), decipher.final()]) } catch {
      throw new Error("this system's keychain does not open this machine's data key: another user or another machine sealed it")
    }
  }

  /** One IPC question of the runtime, answered: the bytes, or the words of the refusal, never a key in them. */
  answer(message) {
    try {
      if (!["wrap", "unwrap"].includes(message.op) || typeof message.bytes !== "string" || typeof message.context !== "string" || message.context.length > 256) throw new Error("the runtime asked the key custody something it does not answer")
      const bytes = Buffer.from(message.bytes, "base64")
      return { bytes: (message.op === "wrap" ? this.wrap(bytes, message.context) : this.unwrap(bytes, message.context)).toString("base64") }
    } catch (error) {
      return { refused: error instanceof Error ? error.message.slice(0, 300) : "the key custody refused" }
    }
  }
}

module.exports = { DesktopKeyCustody, UNAVAILABLE }
