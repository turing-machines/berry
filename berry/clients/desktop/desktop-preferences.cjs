const fs = require("node:fs")
const path = require("node:path")

/** Installation preferences live outside account settings and machine resets. */
class DesktopPreferences {
  #file
  #background = true
  #automaticUpdates = true
  constructor(file) {
    this.#file = file
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf8"))
      this.#background = value.background !== false
      this.#automaticUpdates = value.automaticUpdates !== false
    } catch {}
  }
  read() { return { background: this.#background, automaticUpdates: this.#automaticUpdates } }
  write(value) {
    if (!value || typeof value !== "object" || Object.keys(value).some(key => !["background", "automaticUpdates"].includes(key)) || Object.values(value).some(item => typeof item !== "boolean")) throw new Error("Desktop preferences must be boolean settings")
    const next = { ...this.read(), ...value }
    fs.mkdirSync(path.dirname(this.#file), { recursive: true })
    fs.writeFileSync(this.#file + ".next", JSON.stringify(next), { mode: 0o600, flush: true })
    fs.renameSync(this.#file + ".next", this.#file)
    this.#background = next.background
    this.#automaticUpdates = next.automaticUpdates
    return this.read()
  }
}
module.exports = { DesktopPreferences }
