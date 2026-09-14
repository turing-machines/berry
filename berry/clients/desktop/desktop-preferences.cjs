const fs = require("node:fs")
const path = require("node:path")

/** Installation preferences live outside account settings and machine resets. */
class DesktopPreferences {
  #file
  #background = true
  constructor(file) {
    this.#file = file
    try { this.#background = JSON.parse(fs.readFileSync(file, "utf8")).background !== false } catch {}
  }
  read() { return { background: this.#background } }
  write(value) {
    if (typeof value?.background !== "boolean") throw new Error("background must be boolean")
    fs.mkdirSync(path.dirname(this.#file), { recursive: true })
    fs.writeFileSync(this.#file + ".next", JSON.stringify({ background: value.background }))
    fs.renameSync(this.#file + ".next", this.#file)
    this.#background = value.background
    return this.read()
  }
}
module.exports = { DesktopPreferences }
