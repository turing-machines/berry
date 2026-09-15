/** Projects one guest as a CDP browser containing exactly one page. */
class PageProtocol {
  #guest
  #debugger
  #send
  #attached = false
  #sessions = new Set()
  /** The page's load, held until its network settles: a driver that waits for `load` and then reads the page reads a
   * document whose scripts are still fetching what it shows (Magento's grids, 2026-09-16: "We couldn't find any records"
   * at load, the rows a second later; nine WebArena attempts read that emptiness as the world, two concluded from it).
   * Chromium's own `networkIdle` lifecycle event says when the document's connections have been quiet for half a second;
   * the door delivers the main frame's `load` after it, or after SETTLE_MS at most, and drops a load the next document
   * superseded. Only a driver that enabled lifecycle events is held: it is the one that will hear `networkIdle`. */
  #lifecycle = false
  #main
  #loader
  #idle = false
  #held = []
  #timer
  #settleMs
  static session = "berry-page"
  static SETTLE_MS = 3000

  constructor(guest, send, settleMs = PageProtocol.SETTLE_MS) {
    this.#guest = guest
    this.#debugger = guest.debugger
    this.#send = send
    this.#settleMs = settleMs
  }

  event(method, params, sessionId) {
    if (method === "Target.attachedToTarget") this.#sessions.add(params.sessionId)
    if (method === "Target.detachedFromTarget") this.#sessions.delete(params.sessionId)
    if (sessionId === undefined && this.#settles(method, params)) return
    this.#emit(method, params, sessionId)
  }

  #emit(method, params, sessionId) {
    this.#send({ method, params, ...(sessionId || this.#attached ? { sessionId: sessionId || PageProtocol.session } : {}) })
  }

  /** True when the door kept the event: held for the settle, or dropped as the superseded document's. */
  #settles(method, params) {
    if (!this.#lifecycle) return false
    if (method === "Page.frameNavigated") {
      if (params.frame.parentId !== undefined) return false
      // A new document: what the old one still had to say is no longer the page's.
      this.#main = params.frame.id
      this.#loader = params.frame.loaderId
      this.#idle = false
      this.#release(false)
      return false
    }
    if (this.#loader === undefined) return false
    if (method === "Page.lifecycleEvent") {
      if (params.frameId !== this.#main || params.loaderId !== this.#loader) return false
      if (params.name === "networkIdle") {
        this.#idle = true
        this.#emit(method, params, undefined)
        this.#release(true)
        return true
      }
      return params.name === "load" && this.#hold(method, params)
    }
    return method === "Page.loadEventFired" && this.#hold(method, params)
  }

  #hold(method, params) {
    if (this.#idle) return false
    this.#held.push({ method, params })
    if (this.#timer === undefined) {
      this.#timer = setTimeout(() => this.#release(true), this.#settleMs)
      this.#timer.unref?.()
    }
    return true
  }

  #release(deliver) {
    clearTimeout(this.#timer)
    this.#timer = undefined
    const held = this.#held
    this.#held = []
    if (deliver) for (const { method, params } of held) this.#emit(method, params, undefined)
  }

  async command({ method, params = {}, sessionId }) {
    const root = sessionId === undefined
    if (!root && sessionId !== PageProtocol.session && !this.#sessions.has(sessionId)) throw new Error("Foreign debugger session is forbidden")
    if (method === "Page.setLifecycleEventsEnabled" && (root || sessionId === PageProtocol.session)) this.#lifecycle = params.enabled === true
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
