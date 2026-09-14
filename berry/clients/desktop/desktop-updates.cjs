/** Vendor delivery and the machine's restart boundary have separate owners. */
class DesktopUpdates {
  #updater
  #runtime
  #presentation
  #candidate
  #downloaded
  #preflight
  #activation
  #notify
  #save
  #state
  #operation
  #download
  #checking
  #scheduled
  #attempting = false
  #epoch = 0
  #closed = false
  #timer
  #listeners = []
  constructor({ updater, runtime, presentation, candidate, version, enabled, notify = () => {}, save = () => {}, automatic = true }) {
    this.#updater = updater; this.#runtime = runtime; this.#notify = notify; this.#save = save
    this.#presentation = presentation
    this.#candidate = candidate
    this.#state = { phase: enabled ? "idle" : "unavailable", current: version, automatic, revision: 0 }
    if (!enabled) return
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    updater.channel = `latest-${process.arch}`
    updater.allowDowngrade = false
    updater.allowPrerelease = false
    updater.disableWebInstaller = true
    updater.autoRunAppAfterInstall = true
    const listen = (name, handler) => { updater.on(name, handler); this.#listeners.push([name, handler]) }
    listen("download-progress", value => {
      if (this.#state.phase === "downloading") this.#set({ progress: Math.max(0, Math.min(100, Math.round(value.percent))) })
    })
    listen("update-downloaded", value => {
      if (this.#state.phase !== "downloading" || this.#download?.cancelled) return
      this.#downloaded = value
    })
    listen("error", error => {
      if (this.#state.phase === "installing") {
        this.#fail(error)
        this.#presentation.release()
        void this.#runtime.cancelUpdate().catch(() => {})
      }
      // Discovery/download promises own their errors, including cancellation.
    })
  }
  get state() { return { ...this.#state } }
  #set(value) { this.#state = { ...this.#state, ...value, revision: this.#state.revision + 1 }; this.#notify(this.state) }
  #fail(error) {
    const unpublished = ["ERR_UPDATER_LATEST_VERSION_NOT_FOUND", "ERR_UPDATER_NO_PUBLISHED_VERSIONS"].includes(error?.code)
    this.#set({ phase: "error", message: unpublished ? "No update has been published yet. Your installed version is ready to use." : error?.code === "update_incompatible" ? "This update cannot safely open your machine yet. You can keep using Berry and check for another update later." : "The update could not complete. Your files and history are safe. Please try again." })
  }
  start() {
    if (this.#state.phase === "unavailable" || this.#closed || this.#timer) return
    void this.check()
    this.#timer = setInterval(() => { void this.check() }, 6 * 60 * 60_000)
    this.#timer.unref?.()
  }
  async check() {
    if (this.#closed || this.#operation || ["unavailable", "ready", "waiting", "installing"].includes(this.#state.phase)) return
    const epoch = this.#epoch
    this.#set({ phase: "checking", message: undefined })
    this.#operation = (async () => {
      try {
        const result = await this.#updater.checkForUpdates()
        if (this.#closed || epoch !== this.#epoch) { result?.cancellationToken?.cancel(); return }
        this.#checking = result
        if (!result?.cancellationToken) this.#set({ phase: "idle", version: undefined, progress: undefined })
        else {
          this.#set({ phase: "available", version: result.updateInfo.version })
          if (this.#state.automatic) await this.#downloadUpdate(epoch)
        }
      } catch (error) { if (!this.#closed && epoch === this.#epoch) this.#fail(error) }
    })().finally(() => { this.#operation = undefined })
    return this.#operation
  }
  async #downloadUpdate(epoch) {
    const token = this.#checking?.cancellationToken
    if (!token || token.cancelled) throw new Error("Check for updates before downloading")
    this.#download = token
    this.#downloaded = undefined
    this.#preflight = new AbortController()
    this.#set({ phase: "downloading", progress: 0, message: undefined })
    const timer = setTimeout(() => { token.cancel(); this.#preflight?.abort() }, 15 * 60_000)
    try {
      await this.#updater.downloadUpdate(token)
      if (this.#closed || epoch !== this.#epoch) return
      if (!this.#downloaded || this.#downloaded.version !== this.#checking.updateInfo.version) throw new Error("The vendor did not deliver the selected update")
      this.#set({ progress: 100, message: "Preparing the downloaded update…" })
      await this.#candidate.stage(this.#downloaded, this.#preflight.signal)
      if (this.#closed || epoch !== this.#epoch) return
      this.#set({ phase: "ready", version: this.#downloaded.version, progress: 100, message: undefined })
    }
    catch (error) { if (epoch === this.#epoch && !this.#closed) throw error }
    finally { clearTimeout(timer); this.#download = undefined; this.#preflight = undefined; if (this.#closed) await this.#candidate.clear().catch(() => {}) }
  }
  async action(action, value) {
    if (this.#closed || this.#state.phase === "unavailable") return this.state
    if (action === "automatic") {
      if (typeof value !== "boolean") throw new Error("automatic must be boolean")
      this.#save(value); this.#set({ automatic: value })
    } else if (action === "check") void this.check()
    else if (action === "download" && this.#state.phase === "available" && !this.#operation) {
      const epoch = this.#epoch
      this.#operation = this.#downloadUpdate(epoch).catch(error => { if (!this.#closed && epoch === this.#epoch) this.#fail(error) }).finally(() => { this.#operation = undefined })
    } else if (action === "cancel" && this.#state.phase !== "installing") {
      this.#epoch++
      this.#download?.cancel()
      this.#preflight?.abort()
      this.#activation?.abort()
      clearInterval(this.#scheduled); this.#scheduled = undefined
      this.#presentation.release()
      await this.#runtime.cancelUpdate()
      this.#set({ phase: this.#state.phase === "waiting" ? "ready" : "idle", message: undefined, progress: undefined })
    } else if (action === "install" && this.#state.phase === "ready") {
      const deadline = Date.now() + 24 * 60 * 60_000
      const epoch = this.#epoch
      this.#set({ phase: "waiting", message: "Preparing to restart…" })
      const attempt = () => {
        if (Date.now() >= deadline) { this.#epoch++; this.#activation?.abort(); this.#presentation.release(); void this.#runtime.cancelUpdate().catch(() => {}); clearInterval(this.#scheduled); this.#scheduled = undefined; this.#set({ phase: "ready", message: "The scheduled update expired. Choose Update and restart when you are ready." }); return }
        void this.#install(epoch)
      }
      this.#scheduled = setInterval(attempt, 3000)
      this.#scheduled.unref?.()
      attempt()
    }
    return this.state
  }
  async #install(epoch) {
    if (this.#attempting || this.#closed || epoch !== this.#epoch || this.#state.phase !== "waiting") return
    this.#attempting = true
    try {
      const result = await this.#runtime.prepareUpdate()
      if (this.#closed || epoch !== this.#epoch) { await this.#runtime.cancelUpdate(); return }
      if (!result.ready) { this.#set({ message: result.reason ?? "Waiting for your work to finish." }); return }
      this.#activation = new AbortController()
      const signal = AbortSignal.any([this.#activation.signal, AbortSignal.timeout(180_000)])
      this.#set({ message: "Checking the update against your saved machine…" })
      await this.#candidate.inspect(result, signal)
      signal.throwIfAborted()
      if (this.#closed || epoch !== this.#epoch) { await this.#runtime.cancelUpdate(); return }
      const presentation = await this.#presentation.prepare()
      if (this.#closed || epoch !== this.#epoch || !presentation.ready) {
        this.#presentation.release()
        await this.#runtime.cancelUpdate()
        if (!this.#closed && epoch === this.#epoch) this.#set({ message: presentation.reason ?? "Waiting for the workspace to finish saving." })
        return
      }
      this.#presentation.confirm()
      this.#set({ phase: "installing", message: "Restarting Berry…" })
      clearInterval(this.#scheduled); this.#scheduled = undefined
      await this.#runtime.finishUpdate()
      await this.#candidate.confirm(signal)
      this.#presentation.confirm()
      if (!this.#closed) this.#updater.quitAndInstall(true, true)
    } catch (error) {
      clearInterval(this.#scheduled); this.#scheduled = undefined
      if (!this.#closed && epoch === this.#epoch) this.#fail(error)
      this.#presentation.release()
      await this.#runtime.cancelUpdate().catch(() => {})
    } finally { this.#attempting = false; this.#activation = undefined; if (this.#closed) await this.#candidate.clear().catch(() => {}) }
  }
  close() {
    this.#closed = true; this.#epoch++
    clearInterval(this.#timer); clearInterval(this.#scheduled)
    this.#download?.cancel()
    this.#preflight?.abort(); this.#activation?.abort()
    if (!this.#preflight && !this.#attempting) void this.#candidate.clear().catch(() => {})
    this.#presentation.close()
    for (const [name, handler] of this.#listeners) this.#updater.off(name, handler)
  }
}
module.exports = { DesktopUpdates }
