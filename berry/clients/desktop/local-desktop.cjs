const fs = require("node:fs")
const path = require("node:path")
const { createHash } = require("node:crypto")
const { LocalRuntime } = require("./local-runtime.cjs")
const { LocalSettings } = require("./local-settings.cjs")
const { DesktopKeyCustody } = require("./key-custody.cjs")
const { AccountLogin } = require("./account-login.cjs")
const { InstallationClient, InstallationConfigurationError } = require("./installation-client.cjs")

/** The native local installation owns setup, credentials and backend lifecycle. */
class LocalDesktop {
  #window
  #settings
  #runtime
  #directory
  #executable
  #exportWorker
  #exportRoot
  #environment
  #changing = Promise.resolve()
  #closed = false
  #updating = false
  #accountOrigin
  #distribution
  #profile
  #storage
  #fetch
  #client
  #open
  #login
  #renewal
  #watched
  #watchdog
  #recovering
  #lifetime = new AbortController()
  constructor({ window, directory, resources, environment, storage, accountOrigin, distributionOrigin = accountOrigin, fetch, open, runtimeFactory = options => new LocalRuntime(options) }) {
    this.#window = window
    this.#profile = directory
    this.#storage = storage
    this.#fetch = fetch
    this.#distribution = distributionOrigin
    this.#directory = path.join(directory, "machine")
    this.#executable = path.join(resources, "runtime", "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]))
    this.#exportWorker = path.join(resources, "runtime", "export-worker.cjs")
    this.#exportRoot = path.join(directory, "exports")
    fs.mkdirSync(this.#exportRoot, { recursive: true, mode: 0o700 })
    for (const entry of fs.readdirSync(this.#exportRoot, { withFileTypes: true })) {
      const target = path.join(this.#exportRoot, entry.name)
      if (entry.isDirectory() && /^export-[A-Za-z0-9]+$/.test(entry.name) && Date.now() - fs.statSync(target).mtimeMs > 3600_000) fs.rmSync(target, { recursive: true, force: true })
    }
    this.#environment = Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "LANG"].flatMap(key => typeof environment[key] === "string" ? [[key, environment[key]]] : []))
    fs.mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
    this.#settings = this.#settingsFor(accountOrigin)
    this.#client = new InstallationClient(accountOrigin, fetch)
    this.#accountOrigin = accountOrigin
    this.#open = open
    this.#runtime = runtimeFactory({ directory: this.#directory, executable: this.#executable, environment,
      module: path.join(resources, "runtime", "runtime-child.cjs"),
      // The machine's secrets are sealed under a data key this shell's keychain keeps; the runtime asks over its IPC.
      custody: new DesktopKeyCustody(path.join(directory, "secrets-custody.bin"), storage),
      stopped: () => { if (!this.#closed) void this.ensure().catch(() => {}) },
    })
    this.#watchdog = setInterval(() => { if (this.origin) void this.ensure().catch(() => {}) }, 15_000)
    this.#watchdog.unref()
  }
  get origin() { return this.#runtime.origin }
  get accountOrigin() { return this.#accountOrigin }
  // The distribution's Cloud keeps the file it always had; any other account server keeps its own, so switching
  // back finds the installation still paired.
  #settingsFor(origin) {
    const name = origin === this.#distribution ? "local-credentials.bin" : `local-credentials.${createHash("sha256").update(origin).digest("hex").slice(0, 12)}.bin`
    return new LocalSettings(path.join(this.#profile, name), this.#storage)
  }
  // Sign-in and the account are pages of the app itself; the shell only names them.
  setup() { return this.#window.loadURL("berry://app/index.html?account") }
  openProfile(section = "") { return this.#window.loadURL(`berry://app/index.html?profile${section ? "#" + section : ""}`) }
  openSettings() { return this.#window.loadURL("berry://app/index.html?settings") }
  ensure() {
    if (this.#closed || this.#updating) return Promise.resolve()
    if (this.#recovering) return this.#recovering
    this.#recovering = this.#changing.then(async () => {
      const configuration = this.#read()
      if (this.#closed || !configuration) return
      if (await this.#runtime.healthy?.()) return
      const workspace = this.#window.webContents.getURL?.().startsWith("berry://app/")
      for (let attempt = 0; attempt < 3; attempt++) {
        if (this.#closed) return
        try {
          await this.#runtime.start({ ...configuration.runtime, gateway: `${configuration.origin}/api/inference`, credentials: { BERRY_CLOUD_TOKEN: configuration.token }, directory: this.#directory, executable: this.#executable })
          this.#schedule(configuration)
          if (workspace && !this.#closed) await this.#window.loadURL("berry://app/index.html")
          return
        } catch (error) {
          if (attempt === 2 || error.code === "runtime_incompatible") {
            if (!this.#closed) await this.setup()
            throw error
          }
          await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)))
        }
      }
    }).finally(() => { this.#recovering = undefined })
    this.#changing = this.#recovering.catch(() => {})
    return this.#recovering
  }
  #trusted(event) {
    return !this.#closed && !this.#updating && event.sender === this.#window.webContents && event.senderFrame === this.#window.webContents.mainFrame &&
      (event.senderFrame.url.startsWith("berry://app/") || new URL(event.senderFrame.url).origin === this.#accountOrigin)
  }
  #change(event, action) {
    const task = this.#changing.then(async () => {
      if (!this.#trusted(event)) return { ok: false, error: "refused" }
      try { await action(); return { ok: true } }
      catch (error) { return { ok: false, error: error.message || "Could not start the local machine. Check your settings and try again." } }
    })
    this.#changing = task.catch(() => {})
    return task
  }
  async #start(configuration) {
    if (this.#closed) throw new Error("Berry is closing")
    clearTimeout(this.#renewal)
    if (!InstallationClient.valid(configuration) || configuration.origin !== this.#accountOrigin) throw new Error("Sign in to reconnect this installation.")
    try {
      configuration = await this.#client.renew(configuration, this.#lifetime.signal)
      this.#settings.write(configuration)
    } catch (error) {
      if (error instanceof InstallationConfigurationError || error.status === 401 || error.status === 403 || this.#closed) throw error
      // Local history and files remain usable during a Cloud outage. Inference still needs Cloud.
    }
    await this.#runtime.start({ ...configuration.runtime, gateway: `${configuration.origin}/api/inference`, credentials: { BERRY_CLOUD_TOKEN: configuration.token }, directory: this.#directory, executable: this.#executable })
    this.#schedule(configuration)
    if (!this.#closed) await this.#window.loadURL("berry://app/index.html")
  }
  async #resume() {
    if (this.#closed) return
    const configuration = this.#read()
    if (configuration) {
      await this.#window.loadURL("berry://app/index.html?startup")
      try { await this.#start(configuration); return } catch { /* Account UI presents actionable admission errors. */ }
    }
    if (!this.#closed) await this.setup()
  }
  async restore() {
    const task = this.#changing.then(() => this.#resume())
    this.#changing = task.catch(() => {})
    return task
  }
  /** Pairs this same machine with another account server: each server's credentials stay their own, the machine stays. */
  retarget(origin) {
    void this.#login?.cancel()
    const task = this.#changing.then(async () => {
      if (this.#closed || origin === this.#accountOrigin) return
      if (this.#updating) throw new Error("Finish the update first.")
      const client = new InstallationClient(origin, this.#fetch)
      this.#release()
      await this.#runtime.stop()
      this.#accountOrigin = origin
      this.#client = client
      this.#settings = this.#settingsFor(origin)
      await this.#resume()
    })
    this.#changing = task.catch(() => {})
    return task
  }
  async stop() {
    this.#closed = true
    clearInterval(this.#watchdog)
    this.#release()
    this.#lifetime.abort()
    await this.#login?.cancel()
    await this.#runtime.stop()
    await this.#changing
    await this.#runtime.stop()
  }
  async prepareUpdate() {
    if (this.#closed || this.#login || this.#recovering || this.#updating) return { ready: false, reason: "Berry is preparing your workspace." }
    const task = this.#changing.then(async () => {
      if (this.#closed || this.#updating) return { ready: false, reason: "Berry is preparing your workspace." }
      this.#updating = true
      try {
        const result = await this.#runtime.update("prepare")
        if (!result.ready) this.#updating = false
        return { ...result, directory: path.join(this.#directory, "state") }
      } catch (error) { this.#updating = false; throw error }
    })
    this.#changing = task.catch(() => {})
    return task
  }
  async finishUpdate() {
    if (!this.#updating) throw new Error("Runtime update was not prepared")
    await this.#runtime.stop()
  }
  async exportData(destination) {
    const prepared = await this.prepareUpdate()
    if (!prepared.ready) throw new Error(prepared.reason || "Finish active work before exporting.")
    let root
    try {
      await this.finishUpdate()
      root = fs.mkdtempSync(path.join(this.#exportRoot, "export-"))
      await new Promise((resolve, reject) => require("node:child_process").execFile(this.#executable, [this.#exportWorker, this.#directory, destination, root],
        { cwd: this.#directory, env: this.#environment, timeout: 300_000, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 65536 },
        error => error ? reject(new Error("The export could not finish. Choose a new filename and try again. Your source files are safe.")) : resolve()))
    } finally {
      try { if (root) fs.rmSync(root, { recursive: true, force: true }) }
      finally { await this.cancelUpdate() }
    }
  }
  async cancelUpdate() {
    try { await this.#runtime.update("cancel") }
    finally { this.#updating = false }
    await this.ensure()
  }
  async #pair(provider) {
    if (this.#login) throw new Error("Sign-in is already open in your browser.")
    let configuration
    this.#login = new AccountLogin({ origin: this.#accountOrigin, open: this.#open,
      redeem: async (token, signal) => { configuration = await this.#client.pair(token, this.#read(), signal) } })
    try {
      await this.#login.run(provider)
      if (this.#closed) throw new Error("Berry is closing")
      await this.#runtime.stop()
      this.#settings.write(configuration)
      await this.#start(configuration)
    } finally { this.#login = undefined }
  }
  socialSignIn(event, provider) { return this.#change(event, () => this.#pair(provider)) }
  async cancelSignIn(event) {
    if (!this.#trusted(event)) return { ok: false, error: "refused" }
    await this.#login?.cancel()
    return { ok: true }
  }
  workspace(event) {
    return this.#change(event, async () => {
      let value = this.#read()
      const account = await this.#client.identity(this.#lifetime.signal)
      if (!account) throw new Error("Sign in to open your local workspace.")
      if (!InstallationClient.valid(value) || value.origin !== this.#accountOrigin || value.accountId !== account) {
        value = await this.#client.fromSession(this.#read(), this.#lifetime.signal)
        await this.#runtime.stop()
        this.#settings.write(value)
      }
      try { await this.#start(value) }
      catch (error) {
        if (![401, 403].includes(error.status)) throw error
        value = await this.#client.fromSession(value, this.#lifetime.signal)
        await this.#runtime.stop()
        this.#settings.write(value)
        await this.#start(value)
      }
    })
  }
  // The page ended the sign-in at the account server before asking this; the key ended with it there.
  signOut(event) { return this.#change(event, () => this.#leave()) }
  /** This computer no longer holds the account: signed out here, or its sign-in ended from any other client. The key
   * is erased; the machine's history and files stay. */
  async #leave() {
    this.#release()
    await this.#runtime.stop()
    this.#settings.clear()
    if (!this.#closed) await this.setup()
  }
  #release() {
    clearTimeout(this.#renewal)
    this.#watched?.stop.abort()
    this.#watched = undefined
  }
  // The key's lifetime door stays open while this computer works under it, so a sign-in ended elsewhere is known when it
  // happens, not at the next renewal. A closed door proves nothing by itself (a Cloud restart closes it too, and a Cloud
  // without the door refuses it): the key's own renewal is the authority. Refused, this computer leaves the workspace
  // at once; renewed, the door is opened again, or left alone where this Cloud holds none. Ends with the key or the shell.
  #watch(configuration) {
    if (this.#watched?.token === configuration.token) return
    this.#watched?.stop.abort()
    const stop = new AbortController()
    this.#watched = { token: configuration.token, stop }
    const client = this.#client
    const signal = AbortSignal.any([stop.signal, this.#lifetime.signal])
    void (async () => {
      for (let wait = 1000; !signal.aborted; wait = Math.min(wait * 2, 30_000)) {
        const opened = Date.now()
        let refused = false
        try { await client.watch(configuration, signal) }
        catch (error) { refused = error.status !== undefined && error.status < 500 }
        if (signal.aborted) return
        try {
          await client.renew(configuration, signal)
          if (refused) return
        } catch (error) {
          if (signal.aborted) return
          if (error.status === 401 || error.status === 403) {
            const task = this.#changing.then(async () => { if (!this.#closed && this.#read()?.token === configuration.token) await this.#leave() })
            this.#changing = task.catch(() => {})
            return
          }
        }
        if (Date.now() - opened > 60_000) wait = 1000
        await new Promise(resolve => {
          const timer = setTimeout(resolve, wait)
          signal.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true })
        })
      }
    })()
  }
  #schedule(configuration) {
    if (this.#closed) return
    this.#watch(configuration)
    clearTimeout(this.#renewal)
    this.#renewal = setTimeout(() => {
      const task = this.#changing.then(async () => {
        if (this.#closed || this.#read()?.token !== configuration.token) return
        if (this.#updating) { this.#schedule(configuration); return }
        try {
          const next = await this.#client.renew(configuration, this.#lifetime.signal)
          this.#settings.write(next)
          this.#schedule(next)
          // The key lives no longer than the sign-in that paired it: asking for the session is what keeps it fresh.
          await this.#client.identity(this.#lifetime.signal).catch(() => {})
        } catch (error) {
          if (error.status === 401 || error.status === 403) await this.#leave()
          else this.#schedule(configuration)
        }
      })
      this.#changing = task.catch(() => {})
    }, 6 * 60 * 60 * 1000)
    this.#renewal.unref()
  }
  #read() {
    const stored = this.#settings.read()
    const value = stored?.kind === "desktop" ? stored.cloud : stored
    return InstallationClient.valid(value) && value.origin === this.#accountOrigin ? value : undefined
  }
}

module.exports = { LocalDesktop }
