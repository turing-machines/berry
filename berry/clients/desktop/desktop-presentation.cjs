const { randomUUID } = require("node:crypto")

/** Acknowledgements belong to the exact application frame asked to save. */
class DesktopPresentation {
  #contents
  #ipc
  #pending
  #held
  #receive
  #changed
  constructor({ contents, ipc }) {
    this.#contents = contents; this.#ipc = ipc
    this.#receive = (event, nonce, result) => {
      const pending = this.#pending
      if (!pending || nonce !== pending.nonce || event.sender !== contents || event.senderFrame !== pending.frame) return
      if (result?.ready === true) this.#held = pending.frame
      pending.finish({ ready: result?.ready === true, ...(typeof result?.reason === "string" ? { reason: result.reason.slice(0, 300) } : {}) })
    }
    this.#changed = () => this.release()
    ipc.on("desktop:update-prepared", this.#receive)
    contents.on("render-process-gone", this.#changed)
    contents.on("destroyed", this.#changed)
    contents.on("did-navigate", this.#changed)
  }
  async prepare() {
    if (this.#contents.isDestroyed()) return { ready: false, reason: "Open Berry to finish the update." }
    if (this.#pending) return this.#pending.promise
    this.#held = undefined
    const nonce = randomUUID(), frame = this.#contents.mainFrame
    let finish
    const promise = new Promise(resolve => { finish = result => { clearTimeout(timer); this.#pending = undefined; resolve(result) } })
    const timer = setTimeout(() => { this.release() }, 15_000)
    this.#pending = { nonce, frame, promise, finish }
    try { frame.send("desktop:update-prepare", nonce, "prepare") }
    catch { this.release() }
    return promise
  }
  confirm() {
    if (!this.#held || this.#contents.isDestroyed() || this.#contents.mainFrame !== this.#held) throw new Error("The workspace changed during update preparation")
  }
  release() {
    this.#held = undefined
    const pending = this.#pending
    pending?.finish({ ready: false, reason: "Waiting for the workspace to finish saving. Reopen Berry if it is not responding." })
    if (!this.#contents.isDestroyed()) {
      try { this.#contents.send("desktop:update-prepare", randomUUID(), "cancel") }
      catch { /* A lost frame has no editable state left to release. */ }
    }
  }
  close() {
    this.release()
    this.#ipc.off("desktop:update-prepared", this.#receive)
    this.#contents.off("render-process-gone", this.#changed)
    this.#contents.off("destroyed", this.#changed)
    this.#contents.off("did-navigate", this.#changed)
  }
}
module.exports = { DesktopPresentation }
