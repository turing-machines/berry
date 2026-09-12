const fs = require("node:fs")
const path = require("node:path")
const { LocalRuntime } = require("./local-runtime.cjs")
const { LocalSettings } = require("./local-settings.cjs")

/** The native local installation owns setup, credentials and backend lifecycle. */
class LocalDesktop {
  #window
  #settings
  #runtime
  #directory
  #executable
  #changing = Promise.resolve()
  #closed = false
  constructor({ window, directory, resources, environment, storage, ipc }) {
    this.#window = window
    this.#directory = path.join(directory, "machine")
    this.#executable = path.join(resources, "runtime", "node", ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]))
    fs.mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
    this.#settings = new LocalSettings(path.join(directory, "local-credentials.bin"), storage)
    this.#runtime = new LocalRuntime({ directory: this.#directory, executable: this.#executable, environment,
      module: path.join(resources, "runtime", "runtime-child.cjs"),
      stopped: () => { if (!this.#closed && !window.isDestroyed()) void this.setup() },
    })
    ipc.handle("local:status", event => {
      if (!this.#trusted(event)) return { configured: false, persistent: false }
      try { return { configured: !!this.#settings.read(), persistent: this.#settings.persistent } }
      catch { return { configured: false, persistent: this.#settings.persistent } }
    })
    ipc.handle("local:configure", (event, value) => this.#change(event, async () => {
      if (!LocalDesktop.valid(value)) throw new Error("Check the provider, model and token limits.")
      await this.#runtime.stop()
      if (this.#closed) throw new Error("Berry is closing")
      this.#settings.write(value)
      await this.#start(value)
    }))
    ipc.handle("local:start", event => this.#change(event, async () => {
      const configuration = this.#settings.read()
      if (!LocalDesktop.valid(configuration)) throw new Error("Enter your provider settings to continue.")
      await this.#start(configuration)
    }))
  }
  get origin() { return this.#runtime.origin }
  setup() { return this.#window.loadURL("berry://app/setup.html") }
  #trusted(event) {
    return !this.#closed && event.sender === this.#window.webContents && event.senderFrame === this.#window.webContents.mainFrame && event.senderFrame.url === "berry://app/setup.html"
  }
  #change(event, action) {
    const task = this.#changing.then(async () => {
      if (!this.#trusted(event)) return { ok: false, error: "refused" }
      try { await action(); return { ok: true } }
      catch { return { ok: false, error: "Could not start the local machine. Check your settings and try again." } }
    })
    this.#changing = task.catch(() => {})
    return task
  }
  async #start(configuration) {
    if (this.#closed) throw new Error("Berry is closing")
    const catalog = JSON.stringify({ providers: { direct: { protocol: configuration.provider, auth_env: "BERRY_PROVIDER_KEY" } },
      models: { [configuration.model]: { provider: "direct", wire: configuration.model, context: configuration.context, max_output: configuration.maxOutput } } })
    await this.#runtime.start({ catalog, model: configuration.model, credentials: { BERRY_PROVIDER_KEY: configuration.key }, directory: this.#directory, executable: this.#executable })
    if (!this.#closed) await this.#window.loadURL("berry://app/index.html")
  }
  async restore() {
    try {
      const configuration = this.#settings.read()
      if (LocalDesktop.valid(configuration)) { await this.#start(configuration); return }
    } catch { /* Unavailable OS credentials return to setup; data stays. */ }
    if (!this.#closed) await this.setup()
  }
  async stop() {
    this.#closed = true
    await this.#runtime.stop()
    await this.#changing
    await this.#runtime.stop()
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
