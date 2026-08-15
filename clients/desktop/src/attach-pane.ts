import { WebContentsView } from "electron"
import type { BrowserWindow, WebContents } from "electron"
import type { PaneBounds, PaneSession } from "../../packages/shell-api/shell-api.ts"
import { SHELL_CAPABILITIES } from "./capabilities.ts"
import { createCdpFacade } from "./cdp-facade.ts"
import type { CdpFacade, DebuggerLike } from "./cdp-facade.ts"
import { START_PAGE_URL } from "./pane-page.ts"

/**
 * The in-dock attach host (research/glass-market.md §5.2): for each
 * attach view the PRODUCT asks to host, the shell composites a
 * WebContentsView over the pane's rectangle, connects the machine's
 * HOST wire (the framed side: '0' relay, '1' control), and bridges
 * the drive protocol through the per-pane CDP facade — the driver
 * gets exactly one pane, never the glass. The machine plumbing is
 * unchanged: this is just another host on the same wire.
 *
 * Laws rendered here:
 *  - the guest pane is REMOTE CONTENT: sandboxed, isolated, NO
 *    preload (checklist #20), on the persistent `attach` partition so
 *    one-time logins survive restarts (the credential canon);
 *  - the user's hand is sensed at the shell and stated on §12.11's
 *    split: real input (before-input-event) claims, OS-focus polling
 *    states presence that only renews — the machine enforces that a
 *    claim can never be born of mere focus;
 *  - death disconnects both ways: wire end/close destroys the pane
 *    and tells the product; releasing the pane closes the wire and
 *    the machine learns departure.
 */

const FOCUS_POLL_MS = 1500
const FOCUS_THROTTLE_MS = 700

export type PaneEvent =
  | Readonly<{ url: string; kind: "status"; holder?: "user" | "model" | null }>
  | Readonly<{ url: string; kind: "ended" }>
  /** The hosted content's OWN title — client-side chrome, never the
   * machine's: the seat label is provisioned, the sitting content
   * names itself here. */
  | Readonly<{ url: string; kind: "title"; title: string }>

type Pane = Readonly<{
  view: WebContentsView
  wire: WebSocket
  facade: CdpFacade
  timers: readonly NodeJS.Timeout[]
  dispose: (notify: boolean) => void
}>

/** The one adapter from Electron's per-pane debugger to the facade's
 * transport seam — attaches on creation; shared with the smoke road. */
export const debuggerOf = (contents: WebContents): DebuggerLike => {
  contents.debugger.attach("1.3")
  return {
    sendCommand: (method, params, sessionId) => (sessionId === undefined ? contents.debugger.sendCommand(method, params) : contents.debugger.sendCommand(method, params, sessionId)),
    onMessage: (handler) =>
      contents.debugger.on("message", (_event, method, params, sessionId) => handler({ method, params, ...(sessionId === "" || sessionId === undefined ? {} : { sessionId }) })),
    onDetach: (handler) => contents.debugger.on("detach", () => handler()),
  }
}

/** Attach the per-pane facade to a webContents: the debugger opens,
 * the REAL main-frame identity is read from the tree (Chromium's
 * invariant: a page target's id IS its main frame's id — a minted id
 * cost a live desktop its whole driving road), and the facade speaks
 * for exactly that page. */
export const attachFacade = async (contents: WebContents, send: (text: string) => void): Promise<CdpFacade> => {
  const transport = debuggerOf(contents)
  const tree = (await transport.sendCommand("Page.getFrameTree")) as { frameTree?: { frame?: { id?: string; url?: string } } }
  const frame = tree.frameTree?.frame
  if (frame === undefined || typeof frame.id !== "string") throw new Error("the pane's frame tree answered no main frame")
  return createCdpFacade(transport, { targetId: frame.id, url: frame.url ?? "", userAgent: contents.getUserAgent(), chromeVersion: process.versions.chrome ?? "0" }, send)
}

export type PaneHost = Readonly<{
  host: (url: string, bounds: PaneBounds, session?: PaneSession) => Promise<Readonly<{ ok: boolean; error?: string }>>
  place: (url: string, bounds: PaneBounds) => void
  release: (url: string) => void
  disposeAll: () => void
}>

/** The shell's native session memory seam (pane-memory.ts is the pure
 * fold; main.ts owns the file): where a pane last stood, by the
 * product's stable identity. */
export type PaneMemoryPort = Readonly<{
  recall: (line: string, name: string) => string | undefined
  remember: (line: string, name: string, url: string) => void
}>

export const createPaneHost = (window: BrowserWindow, emit: (event: PaneEvent) => void, memory?: PaneMemoryPort): PaneHost => {
  const panes = new Map<string, Pane>()

  const destroy = (url: string, notify: boolean): void => {
    const pane = panes.get(url)
    if (pane === undefined) return
    panes.delete(url)
    pane.dispose(notify)
  }

  const host = async (url: string, bounds: PaneBounds, session?: PaneSession): Promise<Readonly<{ ok: boolean; error?: string }>> => {
    destroy(url, false)
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:attach" },
    })
    // A pane never spawns windows: a popup would live OUTSIDE the
    // focus/guard arbitration and the dock. target=_blank and
    // window.open navigate the pane itself instead.
    view.webContents.setWindowOpenHandler(({ url: openUrl }) => {
      if (/^https?:/.test(openUrl)) void view.webContents.loadURL(openUrl)
      return { action: "deny" }
    })
    const cleanupView = (): void => {
      try {
        window.contentView.removeChildView(view)
      } catch {}
      try {
        view.webContents.close()
      } catch {}
    }
    try {
      window.contentView.addChildView(view)
      view.setBounds(bounds)
      // A transparent pane over a dark window read as a black dead
      // screen; the pane paints its own ground and states readiness.
      view.setBackgroundColor("#ffffff")
      // Session restore (the shell's native memory): the pane wakes on
      // the last address it stood at under the product's identity — a
      // restarted stack once greeted the user with the start page's
      // search box where their page had been. A failed wake still
      // means a live pane: fall back to the start page, never a
      // refusal.
      const remembered = session === undefined ? undefined : memory?.recall(session.line, session.name)
      if (remembered !== undefined) {
        try {
          await view.webContents.loadURL(remembered)
        } catch {
          await view.webContents.loadURL(START_PAGE_URL)
        }
      } else {
        await view.webContents.loadURL(START_PAGE_URL)
      }
    } catch (error) {
      cleanupView()
      return { ok: false, error: `the pane never opened: ${error instanceof Error ? error.message : String(error)}` }
    }

    let wire: WebSocket
    try {
      // §12.8 reservation and tenancy: the wire STATES who hosts and
      // WHICH OFFER it fulfills — the machine admits only the reserved
      // offer and remembers the identity, so this shell's departed
      // views wait for it and a fallback bridge can never take a
      // desktop-reserved pane, in any scheduling order.
      wire = new WebSocket(
        `${url.replace(/^http/, "ws")}${url.includes("?") ? "&" : "?"}client=berry-desktop&offer=${encodeURIComponent(SHELL_CAPABILITIES.attachOffer)}`,
      )
      await new Promise<void>((resolve, reject) => {
        wire.addEventListener("open", () => resolve())
        wire.addEventListener("error", () => reject(new Error("the machine's host wire refused the connection")))
      })
    } catch (error) {
      cleanupView()
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    wire.binaryType = "arraybuffer"

    let facade: CdpFacade
    try {
      facade = await attachFacade(view.webContents, (text) => {
        if (wire.readyState === WebSocket.OPEN) wire.send(`0${text}`)
      })
    } catch (error) {
      cleanupView()
      try {
        wire.close()
      } catch {}
      return { ok: false, error: `debugger attach failed: ${error instanceof Error ? error.message : String(error)}` }
    }

    wire.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        if (event.data.startsWith("0")) {
          facade.fromDriver(event.data.slice(1))
          return
        }
        if (event.data.startsWith("1")) {
          try {
            const control = JSON.parse(event.data.slice(1)) as { status?: { holder?: "user" | "model" | null }; end?: unknown }
            if (control.status !== undefined) emit({ url, kind: "status", holder: control.status.holder ?? null })
            if (control.end !== undefined) destroy(url, true)
          } catch {}
        }
        return
      }
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      if (bytes[0] === 0x30) facade.fromDriver(Buffer.from(bytes.subarray(1)).toString("utf8"))
    })
    wire.addEventListener("close", () => destroy(url, true))

    // The user's hand, sensed at the shell and STATED on §12.11's
    // split: real input (before-input-event) CLAIMS; holding OS focus
    // only states PRESENCE, which renews a standing claim and can
    // never create one — a freshly composited pane takes OS focus by
    // mounting, and a poll that claimed on it once blocked the model
    // as a fictional human hand; leaving releases. Mouse clicks ride
    // before-input-event too on this webContents; finer mouse sensing
    // lands with the WM pass.
    const sendFocus = (kind: "interacted" | "present" | "release"): void => {
      if (wire.readyState !== WebSocket.OPEN) return
      const focus = kind === "interacted" ? { interacted: true } : kind === "present" ? { present: true } : { present: false }
      wire.send(`1${JSON.stringify({ focus })}`)
    }
    let lastClaim = 0
    view.webContents.on("before-input-event", () => {
      const now = Date.now()
      if (now - lastClaim > FOCUS_THROTTLE_MS) {
        lastClaim = now
        sendFocus("interacted")
      }
    })
    // Every navigation — the user's own hand or the driver's — moves
    // the remembered address; in-page route changes count (an SPA's
    // address is its state too).
    if (session !== undefined && memory !== undefined) {
      const note = (_event: unknown, navigatedUrl: string): void => memory.remember(session.line, session.name, navigatedUrl)
      view.webContents.on("did-navigate", note)
      view.webContents.on("did-navigate-in-page", note)
    }
    // The content's own title, client-side only — the pane bar shows
    // "label · title" without the machine ever seeing what the user
    // browses.
    view.webContents.on("page-title-updated", (_event, title) => emit({ url, kind: "title", title: title.slice(0, 120) }))

    let wasFocused = false
    const focusTimer = setInterval(() => {
      let focused = false
      try {
        focused = view.webContents.isFocused()
      } catch {
        return
      }
      if (focused) sendFocus("present")
      else if (wasFocused) sendFocus("release")
      wasFocused = focused
    }, FOCUS_POLL_MS)
    focusTimer.unref?.()

    panes.set(url, {
      view,
      wire,
      facade,
      timers: [focusTimer],
      dispose: (notify: boolean): void => {
        clearInterval(focusTimer)
        facade.close()
        try {
          wire.close()
        } catch {}
        cleanupView()
        if (notify) emit({ url, kind: "ended" })
      },
    })
    return { ok: true }
  }

  return {
    host,
    place: (url, bounds): void => {
      panes.get(url)?.view.setBounds(bounds)
    },
    release: (url): void => destroy(url, false),
    disposeAll: (): void => {
      for (const url of [...panes.keys()]) destroy(url, false)
    },
  }
}
