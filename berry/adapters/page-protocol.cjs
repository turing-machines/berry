/** Projects one guest as a CDP browser containing exactly one page. */
class PageProtocol {
  #guest
  #debugger
  #send
  #attached = false
  #sessions = new Set()
  static session = "berry-page"

  constructor(guest, send) {
    this.#guest = guest
    this.#debugger = guest.debugger
    this.#send = send
  }


  event(method, params, sessionId) {
    if (method === "Target.attachedToTarget") this.#sessions.add(params.sessionId)
    if (method === "Target.detachedFromTarget") this.#sessions.delete(params.sessionId)
    this.#send({ method, params, ...(sessionId || this.#attached ? { sessionId: sessionId || PageProtocol.session } : {}) })
  }

  async command({ method, params = {}, sessionId }) {
    const root = sessionId === undefined
    if (!root && sessionId !== PageProtocol.session && !this.#sessions.has(sessionId)) throw new Error("Foreign debugger session is forbidden")
    if (method === "Page.close") throw new Error("The browser session owns this page's lifetime; disconnect automation or close the browser session through its owner")
    if (method === "Page.captureScreenshot") {
      if (!root && sessionId !== PageProtocol.session) throw new Error("Capture the page viewport, not an iframe session")
      return this.#guest.captureScreenshot(params)
    }
    if (method === "Browser.getVersion") {
      // Each CDP connection initializes its own view of the standing guest.
      this.#attached = false
      return this.#debugger.sendCommand(method)
    }
    if (method === "Target.getTargetInfo" || (root && ["Target.getTargets", "Target.setDiscoverTargets", "Target.setAutoAttach", "Target.attachToTarget"].includes(method))) {
      const { targetInfo } = await this.#debugger.sendCommand("Target.getTargetInfo")
      if (params.targetId !== undefined && params.targetId !== targetInfo.targetId) throw new Error("Foreign target selection is forbidden")
      const info = { ...targetInfo, type: "page", browserContextId: targetInfo.browserContextId || "berry-guest" }
      if (method === "Target.getTargetInfo") return { targetInfo: info }
      if (method === "Target.getTargets") return { targetInfos: [info] }
      if (method === "Target.setDiscoverTargets") {
        if (params.discover) this.#send({ method: "Target.targetCreated", params: { targetInfo: info } })
      } else if (method === "Target.attachToTarget" || params.autoAttach) {
        if (!this.#attached) {
          // The guest debugger outlives drivers. Enabled domains do not replay
          // existing iframe sessions or execution contexts to a new CDP client.
          await this.#debugger.sendCommand("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
          this.#sessions.clear()
          await this.#debugger.sendCommand("Runtime.disable")
          this.#attached = true
          this.#send({ method: "Target.attachedToTarget", params: { sessionId: PageProtocol.session, targetInfo: info, waitingForDebugger: false } })
        }
      } else this.#attached = false
      return method === "Target.attachToTarget" ? { sessionId: PageProtocol.session } : {}
    }
    if (method === "Target.detachFromTarget" && params.sessionId === PageProtocol.session) {
      this.#attached = false
      return {}
    }
    if (/^(Browser|Target)\./.test(method) && !["Target.setAutoAttach", "Target.detachFromTarget"].includes(method)) throw new Error("This endpoint controls one browser page, not the host application; Playwright requires noDefaults: true")
    if (method === "Target.detachFromTarget" && !this.#sessions.has(params.sessionId)) throw new Error("Foreign debugger session is forbidden")
    return this.#debugger.sendCommand(method, params, sessionId === PageProtocol.session ? undefined : sessionId)
  }
}

module.exports = { PageProtocol }
