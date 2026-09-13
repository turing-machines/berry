const fs = require("node:fs")
const path = require("node:path")

/** Native credential storage, independent of the graph and of browser cookies. */
class LocalSettings {
  #file
  #storage
  #memory
  constructor(file, storage) { this.#file = file; this.#storage = storage }
  get persistent() {
    return this.#storage.isEncryptionAvailable() && this.#storage.getSelectedStorageBackend?.() !== "basic_text"
  }
  read() {
    if (this.#memory) return this.#memory
    if (!this.persistent || !fs.existsSync(this.#file)) return undefined
    return JSON.parse(this.#storage.decryptString(fs.readFileSync(this.#file)))
  }
  write(configuration) {
    if (this.persistent) {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 })
      const next = `${this.#file}.next`
      fs.writeFileSync(next, this.#storage.encryptString(JSON.stringify(configuration)), { mode: 0o600 })
      fs.renameSync(next, this.#file)
    }
    this.#memory = configuration
  }
  clear() {
    fs.rmSync(this.#file, { force: true })
    fs.rmSync(`${this.#file}.next`, { force: true })
    this.#memory = undefined
  }
}

module.exports = { LocalSettings }
