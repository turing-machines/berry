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

  async #screenshot(params) {
    const format = params.format ?? "png"
    if (!["png", "jpeg"].includes(format)) throw new Error("Desktop screenshots support PNG and JPEG")
    const quality = params.quality ?? 80
    if (!Number.isInteger(quality) || quality < 0 || quality > 100) throw new Error("Screenshot quality must be an integer in 0..100")
    const { cssVisualViewport: view } = await this.#debugger.sendCommand("Page.getLayoutMetrics")
    const clip = params.clip
    if (clip !== undefined && (![clip.x, clip.y, clip.width, clip.height, clip.scale].every(Number.isFinite) || clip.width <= 0 || clip.height <= 0 || clip.scale <= 0)) throw new Error("Screenshot clip must have finite coordinates and positive dimensions and scale")
    // CDP captureScreenshot can hang on embedded guests, including after a
    // successful capture. Electron owns the guest's actual compositor surface.
    let image = await this.#guest.capturePage(undefined, { stayHidden: true, stayAwake: true })
    if (image.isEmpty()) throw new Error("Desktop has no rendered browser image yet")
    if (clip !== undefined) {
      const zoom = this.#guest.getZoomFactor()
      const rect = { x: Math.round((clip.x - view.pageX) * zoom), y: Math.round((clip.y - view.pageY) * zoom), width: Math.round(clip.width * zoom), height: Math.round(clip.height * zoom) }
      const size = image.getSize()
      // CDP clientWidth excludes scrollbars; the captured surface includes them.
      if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > size.width || rect.y + rect.height > size.height) throw new Error("Desktop captures the current viewport; scroll or resize the viewport before capturing this region instead of requesting fullPage")
      if (rect.width < 1 || rect.height < 1) throw new Error("Screenshot clip is smaller than a pixel")
      image = image.crop(rect)
    }
    if (clip !== undefined && clip.scale !== 1) {
      const size = image.getSize()
      const width = Math.max(1, Math.round(size.width * clip.scale)), height = Math.max(1, Math.round(size.height * clip.scale))
      if (width * height > 16_777_216) throw new Error("Scaled screenshot exceeds 16777216 pixels")
      image = image.resize({ width, height })
    }
    return { data: (format === "jpeg" ? image.toJPEG(quality) : image.toPNG()).toString("base64") }
  }

  event(method, params, sessionId) {
    if (method === "Target.attachedToTarget") this.#sessions.add(params.sessionId)
    if (method === "Target.detachedFromTarget") this.#sessions.delete(params.sessionId)
    this.#send({ method, params, ...(sessionId || this.#attached ? { sessionId: sessionId || PageProtocol.session } : {}) })
  }

  async command({ method, params = {}, sessionId }) {
    const root = sessionId === undefined
    if (!root && sessionId !== PageProtocol.session && !this.#sessions.has(sessionId)) throw new Error("Foreign debugger session is forbidden")
    if (method === "Page.close") throw new Error("Desktop owns this page's lifetime; disconnect automation or close the browser session through its owner")
    if (method === "Page.captureScreenshot") {
      if (!root && sessionId !== PageProtocol.session) throw new Error("Capture the page viewport, not an iframe session")
      return this.#screenshot(params)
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
