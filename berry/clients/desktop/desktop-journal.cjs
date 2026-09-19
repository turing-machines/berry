const fs = require("node:fs")
const path = require("node:path")

const ROTATE_BYTES = 16 * 1024 * 1024
const KEPT = 3

/** What this installation said, kept beside its other state in logs/desktop.log: the shell's own failures, the Glass
 * renderer's console, and every process that went away, under their time. A packaged shell has no terminal, so
 * until now all of it was said to no one, and a fault on a person's computer could only be guessed at. Appends are
 * synchronous, since the lines that matter are the last before a crash; a file past its size becomes .1, and the
 * oldest of three goes. Guests browse foreign pages: their consoles are theirs, and only their crashes are kept. */
class DesktopJournal {
  #file
  #bytes = 0
  constructor(directory) {
    this.#file = path.join(directory, "desktop.log")
    try { fs.mkdirSync(directory, { recursive: true }); this.#bytes = fs.statSync(this.#file).size } catch {}
  }
  get file() { return this.#file }
  write(source, text) {
    const line = `${new Date().toISOString()} ${source} ${String(text).replace(/\r?\n/g, "\n    ")}\n`
    try {
      if (this.#bytes + line.length > ROTATE_BYTES) this.#rotate()
      fs.appendFileSync(this.#file, line)
      this.#bytes += Buffer.byteLength(line)
    } catch { /* a log that cannot be written never stops what it records */ }
  }
  #rotate() {
    fs.rmSync(`${this.#file}.${KEPT}`, { force: true })
    for (let at = KEPT - 1; at >= 1; at--) try { fs.renameSync(`${this.#file}.${at}`, `${this.#file}.${at + 1}`) } catch {}
    fs.renameSync(this.#file, `${this.#file}.1`)
    this.#bytes = 0
  }
  /** Follows the Electron app: call once, before the first window. `trusted` says whether a page is Glass itself. */
  follow(app, trusted) {
    this.write("shell", `---- started ${app.getName()} ${app.getVersion()} on ${process.platform} ${process.arch}, electron ${process.versions.electron} ----`)
    // The monitor sees what ends the shell without changing how it ends.
    process.on("uncaughtExceptionMonitor", (error, origin) => this.write("shell", `${origin}: ${error?.stack ?? error}`))
    process.on("unhandledRejection", reason => this.write("shell", `unhandled rejection: ${reason?.stack ?? reason}`))
    app.on("child-process-gone", (_event, details) => this.write("shell", `child process gone: ${JSON.stringify(details)}`))
    app.on("render-process-gone", (_event, contents, details) => this.write("shell", `render process gone at ${contents.getURL().slice(0, 200)}: ${JSON.stringify(details)}`))
    app.on("before-quit", () => this.write("shell", "quitting"))
    app.on("web-contents-created", (_event, contents) => {
      contents.on("did-fail-load", (_failed, code, description, url, main) => { if (main && code !== -3) this.write("page", `load failed ${code} ${description}: ${String(url).slice(0, 200)}`) })
      contents.on("unresponsive", () => this.write("page", `unresponsive: ${contents.getURL().slice(0, 200)}`))
      contents.on("console-message", event => {
        if (!trusted(contents.getURL())) return
        this.write(`glass:${event.level}`, `${event.message}${event.sourceId ? ` (${String(event.sourceId).split("/").at(-1)}:${event.lineNumber})` : ""}`)
      })
    })
  }
}

module.exports = { DesktopJournal }
