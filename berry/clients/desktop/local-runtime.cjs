const { fork } = require("node:child_process")

/** One shell owns one local backend. A crash never replays model input. */
class LocalRuntime {
  #options
  #child
  #starting
  #closing
  #origin
  #heartbeat
  #exited
  constructor(options) { this.#options = options }
  get origin() { return this.#origin }

  start(configuration) {
    if (this.#closing) return Promise.reject(new Error("Local runtime is stopping"))
    if (this.#origin) return Promise.resolve(this.#origin)
    if (this.#starting) return this.#starting
    const child = fork(this.#options.module, [], {
      execPath: this.#options.executable, execArgv: [], cwd: this.#options.directory,
      env: this.#options.environment,
      stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
    })
    this.#child = child
    // Provider/process output is not copied into shell diagnostics or UI.
    child.stderr.on("data", () => {})
    this.#exited = new Promise(resolve => { child.once("exit", resolve); child.once("error", resolve) })
    this.#starting = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error("Local runtime startup timed out")); child.kill("SIGKILL") }, 30_000)
      const failed = () => { clearTimeout(timer); reject(new Error("Local runtime could not start")) }
      child.once("error", failed)
      child.once("exit", () => {
        failed()
        clearInterval(this.#heartbeat)
        if (this.#child === child) { this.#origin = undefined; this.#child = undefined }
        if (!this.#closing) this.#options.stopped?.()
      })
      child.on("message", message => {
        if (message?.kind === "ready") {
          let url
          try { url = new URL(message.origin) } catch { failed(); child.kill("SIGKILL"); return }
          if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) { failed(); child.kill("SIGKILL"); return }
          clearTimeout(timer)
          this.#origin = url.origin
          resolve(this.#origin)
        } else if (message?.kind === "failed") { failed(); child.kill("SIGKILL") }
      })
      child.send({ kind: "boot", configuration }, error => { if (error) failed() })
      this.#heartbeat = setInterval(() => { if (child.connected) child.send({ kind: "heartbeat" }, () => {}) }, 2000)
      this.#heartbeat.unref()
    }).catch(async error => { await this.stop(); throw error }).finally(() => { this.#starting = undefined })
    return this.#starting
  }

  stop() {
    if (this.#closing) return this.#closing
    const child = this.#child
    if (!child) return Promise.resolve()
    this.#closing = (async () => {
      if (child.connected) child.send({ kind: "stop" }, () => {})
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000)
      try { await this.#exited } finally {
        clearTimeout(timer); clearInterval(this.#heartbeat)
        if (this.#child === child) { this.#child = undefined; this.#origin = undefined }
      }
    })().finally(() => { this.#closing = undefined })
    return this.#closing
  }
}

module.exports = { LocalRuntime }
