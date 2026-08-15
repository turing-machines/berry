/**
 * The pane's CDP facade — PURE protocol logic (research/
 * glass-market.md §1: `webContents.debugger` is a per-pane CDP
 * transport; a browser-level endpoint over the WHOLE shell would hand
 * the driver every webContents including the glass itself). This
 * facade narrows the capability to EXACTLY ONE pane: it terminates
 * the browser-level protocol a standard driving tool expects
 * (Playwright `connectOverCDP`: Browser.getVersion, Target discovery
 * and attach, flat sessions) and forwards session-scoped traffic to
 * the one attached target verbatim.
 *
 * Laws:
 *  - one target, one minted top session; nested sessions (OOPIFs) the
 *    target itself spawns pass through 1:1 — the bijection is
 *    top-session ↔ no-sessionId on the debugger wire;
 *  - the pane's LIFE is never the driver's: Browser.close and
 *    Target.createTarget refuse stating whose the lifecycle is (the
 *    view law owns it);
 *  - unknown browser-level methods answer a protocol error, never
 *    silence — a hung driver teaches nothing.
 */

export type DebuggerEvent = Readonly<{ method: string; params: unknown; sessionId?: string }>

/** The one seam to Electron: an ALREADY-ATTACHED debugger transport
 * for a single target. Kept minimal so witnesses drive the facade
 * with a fake. */
export type DebuggerLike = Readonly<{
  sendCommand: (method: string, params?: unknown, sessionId?: string) => Promise<unknown>
  onMessage: (handler: (event: DebuggerEvent) => void) => void
  onDetach: (handler: () => void) => void
}>

/** `targetId` MUST be the pane's REAL main-frame id (Chromium's
 * invariant: a page target's id equals its main frame's id — a
 * minted id made Playwright build a phantom main frame, watch the
 * frame tree contradict it, and detach the page it was about to
 * drive). The caller reads it from Page.getFrameTree at attach. */
export type FacadeMeta = Readonly<{ targetId: string; url: string; userAgent: string; chromeVersion: string }>

export type CdpFacade = Readonly<{
  fromDriver: (text: string) => void
  close: () => void
}>

type Wire = Readonly<{ id?: number; method?: string; params?: unknown; sessionId?: string }>

const mintSession = (targetId: string): string => `attach-session-${targetId}`

export const createCdpFacade = (target: DebuggerLike, meta: FacadeMeta, send: (text: string) => void): CdpFacade => {
  let topSession: string | undefined
  let closed = false

  const emit = (message: object): void => {
    if (!closed) send(JSON.stringify(message))
  }

  const targetInfo = () => ({
    targetId: meta.targetId,
    type: "page",
    title: "",
    url: meta.url,
    attached: true,
    canAccessOpener: false,
    browserContextId: "attach-pane",
  })

  const attachTop = (): string => {
    if (topSession === undefined) {
      topSession = mintSession(meta.targetId)
      emit({ method: "Target.attachedToTarget", params: { sessionId: topSession, targetInfo: targetInfo(), waitingForDebugger: false } })
    }
    return topSession
  }

  target.onMessage((event) => {
    // The bijection: the target's own top-level events wear the minted
    // session; nested sessions the target spawned pass through as-is.
    if (event.sessionId === undefined) {
      if (topSession !== undefined) emit({ method: event.method, params: event.params, sessionId: topSession })
      return
    }
    emit({ method: event.method, params: event.params, sessionId: event.sessionId })
  })
  target.onDetach(() => {
    if (topSession !== undefined) emit({ method: "Target.detachedFromTarget", params: { sessionId: topSession, targetId: meta.targetId } })
  })

  const forward = (wire: Wire, sessionId: string | undefined): void => {
    void target
      .sendCommand(wire.method ?? "", wire.params, sessionId)
      .then((result) => emit({ id: wire.id, ...(wire.sessionId === undefined ? {} : { sessionId: wire.sessionId }), result: result ?? {} }))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        emit({ id: wire.id, ...(wire.sessionId === undefined ? {} : { sessionId: wire.sessionId }), error: { code: -32000, message } })
      })
  }

  const browserLevel = (wire: Wire): void => {
    const reply = (result: object): void => emit({ id: wire.id, result })
    const refuse = (message: string): void => emit({ id: wire.id, error: { code: -32000, message } })
    switch (wire.method) {
      case "Browser.getVersion":
        reply({ protocolVersion: "1.3", product: `Chrome/${meta.chromeVersion}`, revision: "", userAgent: meta.userAgent, jsVersion: "" })
        return
      case "Target.setDiscoverTargets":
        reply({})
        emit({ method: "Target.targetCreated", params: { targetInfo: targetInfo() } })
        return
      case "Target.getBrowserContexts":
        reply({ browserContextIds: [] })
        return
      case "Target.getTargets":
        reply({ targetInfos: [targetInfo()] })
        return
      case "Target.getTargetInfo":
        reply({ targetInfo: targetInfo() })
        return
      case "Target.setAutoAttach":
        reply({})
        attachTop()
        return
      case "Target.attachToTarget":
        reply({ sessionId: attachTop() })
        return
      case "Target.detachFromTarget":
        reply({})
        return
      case "Browser.setDownloadBehavior":
      case "Browser.getWindowForTarget":
        reply(wire.method === "Browser.getWindowForTarget" ? { windowId: 1, bounds: {} } : {})
        return
      case "Browser.close":
        refuse("the attach pane's lifecycle belongs to the client and the view law — withdraw the view to end it, never Browser.close")
        return
      case "Target.createTarget":
        refuse("one pane, one view — a second page needs its own attach view (spawn another adapter)")
        return
      case "Target.closeTarget":
        refuse("the attach pane's lifecycle belongs to the client and the view law — the driver may not close the pane")
        return
      default:
        refuse(`'${wire.method ?? ""}' is not available at the browser level of an attach pane`)
        return
    }
  }

  return {
    fromDriver: (text: string): void => {
      let wire: Wire
      try {
        wire = JSON.parse(text) as Wire
      } catch {
        return // an agnostic relay may carry noise; noise is not a command
      }
      if (typeof wire.method !== "string") return
      if (wire.sessionId === undefined) {
        browserLevel(wire)
        return
      }
      // The ONE session-level interception: closing the page kills the
      // pane's content while the view lives on — a dead black pane.
      // The pane's life belongs to the view law; a driver's teardown
      // must drop the connection, never the page.
      if (wire.method === "Page.close") {
        emit({ id: wire.id, sessionId: wire.sessionId, error: { code: -32000, message: "the attach pane's lifecycle belongs to the client and the view law — disconnect instead of closing the page" } })
        return
      }
      if (wire.sessionId === topSession) {
        forward(wire, undefined)
        return
      }
      forward(wire, wire.sessionId)
    },
    close: (): void => {
      closed = true
    },
  }
}
