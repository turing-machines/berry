const fs = require("node:fs")
const path = require("node:path")
const { LocalRuntime } = require("./local-runtime.cjs")
const { LocalSettings } = require("./local-settings.cjs")
const { AccountLogin } = require("./account-login.cjs")
const { InstallationClient } = require("./installation-client.cjs")

/** The native local installation owns setup, credentials and backend lifecycle. */
class LocalDesktop {
  #window
  #settings
  #runtime
  #directory
  #executable
  #changing = Promise.resolve()
  #closed = false
  #accountOrigin
  #fetch
  #open
  #login
  #renewal
  #problem = ""
  #lifetime = new AbortController()
  constructor({ window, directory, resources, environment, storage, ipc, accountOrigin, fetch, open, runtimeFactory = options => new LocalRuntime(options) }) {
    this.#window = window
    this.#directory = path.join(directory, "machine")
    this.#executable = path.join(resources, "runtime", "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]))
    fs.mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
    this.#settings = new LocalSettings(path.join(directory, "local-credentials.bin"), storage)
    new InstallationClient(accountOrigin, fetch)
    this.#accountOrigin = accountOrigin
    this.#fetch = fetch
    this.#open = open
    this.#runtime = runtimeFactory({ directory: this.#directory, executable: this.#executable, environment,
      module: path.join(resources, "runtime", "runtime-child.cjs"),
      stopped: () => { if (!this.#closed && !window.isDestroyed()) void this.setup() },
    })
    ipc.handle("local:status", event => {
      if (!this.#trusted(event)) return { configured: false, persistent: false }
      try {
        const value = this.#read()
        const cloud = this.#record().cloud
        return { configured: LocalDesktop.valid(value) || InstallationClient.valid(value), persistent: this.#settings.persistent,
          accountOrigin: this.#accountOrigin, email: InstallationClient.valid(cloud) ? cloud.email : undefined,
          cloud: InstallationClient.valid(cloud), message: this.#problem }
      }
      catch { return { configured: false, persistent: this.#settings.persistent } }
    })
    ipc.handle("local:configure", (event, value) => this.#change(event, async () => {
      if (!LocalDesktop.valid(value)) throw new Error("Check the provider, model and token limits.")
      clearTimeout(this.#renewal)
      await this.#runtime.stop()
      if (this.#closed) throw new Error("Berry is closing")
      this.#save(value)
      await this.#start(value)
    }))
    ipc.handle("local:start", event => this.#change(event, async () => {
      const configuration = this.#read()
      if (!LocalDesktop.valid(configuration) && !InstallationClient.valid(configuration)) throw new Error("Sign in or enter your provider settings to continue.")
      await this.#start(configuration)
    }))
    ipc.handle("local:connect", (event, origin) => this.#change(event, async () => {
      new InstallationClient(origin, this.#fetch)
      this.#accountOrigin = origin
      await this.#pair()
    }))
    ipc.handle("local:connect-cancel", async event => {
      if (!this.#trusted(event)) return { ok: false, error: "refused" }
      await this.#login?.cancel()
      return { ok: true }
    })
    ipc.handle("local:disconnect", event => this.signOut(event))
  }
  get origin() { return this.#runtime.origin }
  get accountOrigin() { return this.#accountOrigin }
  setup() { return this.#window.loadURL("berry://app/setup.html") }
  async openProfile() {
    const value = this.#record().cloud
    if (InstallationClient.valid(value)) { this.#accountOrigin = value.origin; await this.#window.loadURL(`${value.origin}/profile`) }
    else await this.setup()
  }
  #trusted(event, account = false) {
    return !this.#closed && event.sender === this.#window.webContents && event.senderFrame === this.#window.webContents.mainFrame &&
      (event.senderFrame.url === "berry://app/setup.html" || (account && new URL(event.senderFrame.url).origin === this.#accountOrigin))
  }
  #change(event, action, account = false) {
    const task = this.#changing.then(async () => {
      if (!this.#trusted(event, account)) return { ok: false, error: "refused" }
      try { await action(); return { ok: true } }
      catch (error) { return { ok: false, error: error.message || "Could not start the local machine. Check your settings and try again." } }
    })
    this.#changing = task.catch(() => {})
    return task
  }
  async #start(configuration) {
    if (this.#closed) throw new Error("Berry is closing")
    clearTimeout(this.#renewal)
    if (InstallationClient.valid(configuration)) {
      this.#accountOrigin = configuration.origin
      try {
        configuration = await new InstallationClient(configuration.origin, this.#fetch).renew(configuration, this.#lifetime.signal)
        this.#save(configuration)
        this.#problem = ""
      } catch (error) {
        this.#problem = error.message
        if (error.status === 401 || error.status === 403 || this.#closed) throw error
        // Local history and files remain usable during a Cloud outage. Inference still needs Cloud.
      }
      await this.#runtime.start({ ...configuration.runtime, credentials: { BERRY_CLOUD_TOKEN: configuration.token }, directory: this.#directory, executable: this.#executable })
      this.#schedule(configuration)
      if (!this.#closed) await this.#window.loadURL("berry://app/index.html")
      return
    }
    const catalog = JSON.stringify({ providers: { direct: { protocol: configuration.provider, auth_env: "BERRY_PROVIDER_KEY" } },
      models: { [configuration.model]: { provider: "direct", wire: configuration.model, context: configuration.context, max_output: configuration.maxOutput } } })
    await this.#runtime.start({ catalog, model: configuration.model, credentials: { BERRY_PROVIDER_KEY: configuration.key }, directory: this.#directory, executable: this.#executable })
    if (!this.#closed) await this.#window.loadURL("berry://app/index.html")
  }
  async restore() {
    try {
      const configuration = this.#read()
      if (LocalDesktop.valid(configuration) || InstallationClient.valid(configuration)) { await this.#start(configuration); return }
    } catch { /* Unavailable OS credentials return to setup; data stays. */ }
    if (!this.#closed) await this.setup()
  }
  async stop() {
    this.#closed = true
    clearTimeout(this.#renewal)
    this.#lifetime.abort()
    await this.#login?.cancel()
    await this.#runtime.stop()
    await this.#changing
    await this.#runtime.stop()
  }
  async #pair(provider) {
    if (this.#login) throw new Error("Sign-in is already open in your browser.")
    const client = new InstallationClient(this.#accountOrigin, this.#fetch)
    let configuration
    this.#login = new AccountLogin({ origin: this.#accountOrigin, open: this.#open,
      redeem: async (token, signal) => { configuration = await client.pair(token, this.#record().cloud, signal) } })
    try {
      await this.#login.run(provider)
      if (this.#closed) throw new Error("Berry is closing")
      await this.#runtime.stop()
      this.#save(configuration)
      await this.#start(configuration)
    } finally { this.#login = undefined }
  }
  socialSignIn(event, provider) { return this.#change(event, () => this.#pair(provider), true) }
  async cancelSignIn(event) {
    if (!this.#trusted(event, true)) return { ok: false, error: "refused" }
    await this.#login?.cancel()
    return { ok: true }
  }
  workspace(event) {
    return this.#change(event, async () => {
      const client = new InstallationClient(this.#accountOrigin, this.#fetch)
      let value = this.#read()
      const account = await client.identity(this.#lifetime.signal)
      if (!account) throw new Error("Sign in to open your local workspace.")
      if (LocalDesktop.valid(value) && this.#record().cloud?.accountId === account) { await this.#start(value); return }
      if (!InstallationClient.valid(value) || value.origin !== this.#accountOrigin || value.accountId !== account) {
        value = await client.fromSession(this.#record().cloud, this.#lifetime.signal)
        await this.#runtime.stop()
        this.#save(value)
      }
      try { await this.#start(value) }
      catch (error) {
        if (![401, 403].includes(error.status)) throw error
        value = await client.fromSession(value, this.#lifetime.signal)
        await this.#runtime.stop()
        this.#save(value)
        await this.#start(value)
      }
    }, true)
  }
  signOut(event) {
    return this.#change(event, async () => {
      const value = this.#record().cloud
      if (InstallationClient.valid(value)) {
        try { await new InstallationClient(value.origin, this.#fetch).disconnect(value, this.#lifetime.signal) }
        catch (error) { if (error.status !== 401) throw error }
      }
      clearTimeout(this.#renewal)
      await this.#runtime.stop()
      const byok = this.#record().byok
      if (LocalDesktop.valid(byok)) this.#settings.write({ kind: "desktop", selected: "byok", byok })
      else this.#settings.clear()
      this.#problem = ""
      await this.setup()
    }, true)
  }
  #schedule(configuration) {
    if (this.#closed) return
    this.#renewal = setTimeout(() => {
      const task = this.#changing.then(async () => {
        if (this.#closed || this.#read()?.token !== configuration.token) return
        try {
          const next = await new InstallationClient(configuration.origin, this.#fetch).renew(configuration, this.#lifetime.signal)
          this.#save(next)
          this.#problem = ""
          this.#schedule(next)
        } catch (error) {
          this.#problem = error.message
          if (error.status === 401 || error.status === 403) { await this.#runtime.stop(); if (!this.#closed) await this.setup() }
          else this.#schedule(configuration)
        }
      })
      this.#changing = task.catch(() => {})
    }, 6 * 60 * 60 * 1000)
    this.#renewal.unref()
  }
  #record() {
    const value = this.#settings.read()
    if (value?.kind === "desktop") return value
    if (InstallationClient.valid(value)) return { kind: "desktop", selected: "cloud", cloud: value }
    return { kind: "desktop", selected: "byok", byok: value }
  }
  #read() {
    const value = this.#record()
    return value[value.selected]
  }
  #save(configuration) {
    const selected = configuration.kind === "cloud" ? "cloud" : "byok"
    this.#settings.write({ ...this.#record(), selected, [selected]: configuration })
  }
  static valid(value) {
    return value && Object.keys(value).sort().join() === "context,key,maxOutput,model,provider" && ["openai", "openrouter"].includes(value.provider)
      && typeof value.model === "string" && value.model.length > 0 && value.model.length <= 200 && !/[\u0000-\u001f]/.test(value.model)
      && typeof value.key === "string" && value.key.length > 0 && value.key.length <= 8192
      && Number.isSafeInteger(value.context) && value.context >= 1024 && value.context <= 2_000_000
      && Number.isSafeInteger(value.maxOutput) && value.maxOutput >= 1 && value.maxOutput <= Math.min(value.context, 500_000)
  }
}

module.exports = { LocalDesktop }
