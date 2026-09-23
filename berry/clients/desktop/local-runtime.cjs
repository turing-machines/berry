const { fork } = require("node:child_process")

/** The resident Desktop owns one backend; opening Glass only ensures its health. */
class LocalRuntime {
  #options
  #child
  #starting
  #closing
  #origin
  #heartbeat
  #exited
  #epoch = 0
  constructor(options) { this.#options = options }
  get origin() { return this.#origin }

  start(configuration) {
    if (this.#closing) return Promise.reject(new Error("Local runtime is stopping"))
    if (this.#starting) return this.#starting
    const epoch = this.#epoch
    this.#starting = (async () => {
      const healthy = await this.healthy()
      if (epoch !== this.#epoch) throw new Error("Local runtime startup was cancelled")
      if (healthy) return this.#origin
      await this.#stop()
      if (epoch !== this.#epoch) throw new Error("Local runtime startup was cancelled")
      return this.#spawn(configuration)
    })().catch(async error => { await this.#stop(); throw error }).finally(() => { this.#starting = undefined })
    return this.#starting
  }

  async healthy() {
    const child = this.#child
    if (!this.#origin || !child?.connected || this.#closing) return false
    const nonce = require("node:crypto").randomUUID()
    return new Promise(resolve => {
      const finish = healthy => { clearTimeout(timer); child.off("message", receive); child.off("exit", exited); resolve(healthy) }
      const receive = message => { if (message?.kind === "health" && message.nonce === nonce) finish(message.origin === this.#origin) }
      const exited = () => finish(false)
      const timer = setTimeout(() => finish(false), 5000)
      child.on("message", receive); child.once("exit", exited)
      child.send({ kind: "health", nonce }, error => { if (error) finish(false) })
    })
  }

  #spawn(configuration) {
    const child = fork(this.#options.module, [], {
      execPath: this.#options.executable, execArgv: [], cwd: this.#options.directory,
      env: this.#options.environment,
      stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
    })
    this.#child = child
    // Provider/process output is not copied into shell diagnostics or UI.
    child.stderr.on("data", () => {})
    this.#exited = new Promise(resolve => { child.once("exit", resolve); child.once("error", resolve) })
    return new Promise((resolve, reject) => {
      let ready = false
      const timer = setTimeout(() => { reject(new Error("Local runtime startup timed out")); child.kill("SIGKILL") }, 30_000)
      const failed = (message = "Local runtime could not start. Please try again.", code = "runtime_start_failed") => { clearTimeout(timer); reject(Object.assign(new Error(typeof message === "string" ? message : "The local runtime process could not be launched. Check the installation."), { code })) }
      child.once("error", failed)
      child.once("exit", () => {
        failed()
        clearInterval(this.#heartbeat)
        if (this.#child === child) { this.#origin = undefined; this.#child = undefined }
        if (ready && !this.#closing) this.#options.stopped?.()
      })
      child.on("message", message => {
        if (message?.kind === "ready") {
          let url
          try { url = new URL(message.origin) } catch { failed(); child.kill("SIGKILL"); return }
          if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/" || url.search || url.hash || url.username || url.password) { failed(); child.kill("SIGKILL"); return }
          clearTimeout(timer)
          ready = true
          this.#origin = url.origin
          resolve(this.#origin)
        } else if (message?.kind === "custody" && typeof message.nonce === "string") {
          // The runtime's data key crosses this private channel alone: the shell's keychain wraps or unwraps it.
          const answer = this.#options.custody?.answer(message) ?? { refused: "this Berry keeps no key custody" }
          if (child.connected) child.send({ kind: "custody", nonce: message.nonce, ...answer }, () => {})
        } else if (message?.kind === "failed") {
          failed(message.code === "runtime_incompatible" ? "This machine needs a compatible version of Berry. Update or repair the installation. Your history and files are safe." : "The local runtime could not initialize. Check the Desktop runtime diagnostics and try again.", message.code)
          child.kill("SIGKILL")
        }
      })
      child.send({ kind: "boot", configuration }, error => { if (error) failed() })
      this.#heartbeat = setInterval(() => { if (child.connected) child.send({ kind: "heartbeat" }, () => {}) }, 2000)
      this.#heartbeat.unref()
    })
  }

  stop() {
    this.#epoch++
    return this.#stop()
  }

  update(action) {
    const child = this.#child
    if (!child) return Promise.resolve({ ready: true })
    if (!child.connected || this.#closing || this.#starting) return Promise.resolve({ ready: false, reason: "The local runtime is restarting." })
    const nonce = require("node:crypto").randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error, value) => { clearTimeout(timer); child.off("message", receive); child.off("exit", exited); error ? reject(error) : resolve(value) }
      const receive = message => { if (message?.kind === "update" && message.nonce === nonce) finish(undefined, { ready: message.ready === true, ...(typeof message.reason === "string" ? { reason: message.reason } : {}), ...(typeof message.head === "string" ? { head: message.head } : {}) }) }
      const exited = () => finish(new Error("Runtime stopped while preparing the update."))
      const timer = setTimeout(() => {
        if (child.connected) child.send({ kind: "update", nonce: require("node:crypto").randomUUID(), action: "cancel" }, () => {})
        finish(new Error("Runtime update preparation timed out."))
      }, 10_000)
      child.on("message", receive); child.once("exit", exited)
      child.send({ kind: "update", nonce, action }, error => { if (error) finish(error) })
    })
  }

  #stop() {
    if (this.#closing) return this.#closing
    const child = this.#child
    if (!child) return Promise.resolve()
    this.#closing = (async () => {
      if (child.connected) child.send({ kind: "stop" }, () => {})
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000)
      let deadline
      try {
        await Promise.race([this.#exited, new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error("Could not confirm that the local runtime stopped. Retry after the operating system releases it.")), 15_000)
        })])
        // An unconfirmed stop retains ownership; it cannot admit a second writer.
        if (this.#child === child) { this.#child = undefined; this.#origin = undefined }
      } finally {
        clearTimeout(timer); clearTimeout(deadline); clearInterval(this.#heartbeat)
      }
    })().finally(() => { this.#closing = undefined })
    return this.#closing
  }
}

module.exports = { LocalRuntime }
