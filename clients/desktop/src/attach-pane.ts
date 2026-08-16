import type { WebContents } from "electron"
import type { PaneSession } from "../../packages/shell-api/shell-api.ts"
import { createCdpFacade } from "./cdp-facade.ts"
import type { CdpFacade, DebuggerLike } from "./cdp-facade.ts"
import { START_PAGE_URL } from "./pane-page.ts"

/**
 * THE ATTACH BRIDGE (research/glass-market.md §5.2): for each attach
 * view the PRODUCT hosts, the shell binds the machine's HOST wire
 * (the framed side: '0' relay, '1' control) to one GUEST webContents
 * and bridges the drive protocol through the per-pane CDP facade —
 * the driver gets exactly one pane, never the glass.
 *
 * THE GUEST LIVES IN THE DOM: the pane is a <webview> element the
 * glass renders (OOPIF — it composites INSIDE the page, so the
 * settings sheet z-indexes above it and a hidden tab is a zero-sized
 * element, content and audio intact). This bridge owns only what the
 * DOM cannot: the wire, the debugger facade, the hand sense, the
 * native session memory. The WebContentsView compositor era — bounds
 * plumbing, occlusion probing, frozen-face snapshots — is dead; a
 * native layer that could never sit under the page's own dialogs was
 * the wrong seat for remote content.
 *
 * Laws rendered here:
 *  - the guest pane is REMOTE CONTENT: sandboxed, isolated, NO
 *    preload (checklist #20), on the persistent `attach` partition so
 *    one-time logins survive restarts (the credential canon) — the
 *    embedder's will-attach-webview hook (main.ts) FORCES this shape
 *    whatever the page asked;
 *  - the user's hand is sensed at the shell and stated on §12.11's
 *    split: real input (before-input-event) claims, OS-focus polling
 *    states presence that only renews — the machine enforces that a
 *    claim can never be born of mere focus;
 *  - death disconnects both ways: wire end/close unbinds and tells
 *    the product; a destroyed guest closes the wire and the machine
 *    learns departure.
 */

const FOCUS_POLL_MS = 1500
const FOCUS_THROTTLE_MS = 700

export type PaneEvent = Readonly<{ url: string; kind: "status"; holder?: "user" | "model" | null }> | Readonly<{ url: string; kind: "ended" }>

type Binding = Readonly<{
  contents: WebContents
  wire: WebSocket
  facade: CdpFacade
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

export type AttachBridge = Readonly<{
  /** Bind the machine's host wire at `wireUrl` to the guest
   * webContents; the ONE binding mechanism for the product's webview
   * guest and the smoke harness alike. Rebinding a wire replaces the
   * standing binding. */
  connect: (wireUrl: string, contents: WebContents, session?: PaneSession, offer?: string) => Promise<Readonly<{ ok: boolean; error?: string }>>
  /** The address a guest wakes on: the remembered last address under
   * the product's identity, or the shell's own start page — the glass
   * never needs to know either. */
  wake: (session?: PaneSession) => string
  disposeAll: () => void
}>

/** The shell's native session memory seam (pane-memory.ts is the pure
 * fold; main.ts owns the file): where a pane last stood, by the
 * product's stable identity. */
export type PaneMemoryPort = Readonly<{
  recall: (line: string, name: string) => string | undefined
  remember: (line: string, name: string, url: string) => void
}>

export const createAttachBridge = (emit: (event: PaneEvent) => void, memory?: PaneMemoryPort): AttachBridge => {
  const bindings = new Map<string, Binding>()

  const unbind = (url: string, notify: boolean): void => {
    const binding = bindings.get(url)
    if (binding === undefined) return
    bindings.delete(url)
    binding.dispose(notify)
  }

  const connect = async (wireUrl: string, contents: WebContents, session?: PaneSession, offer?: string): Promise<Readonly<{ ok: boolean; error?: string }>> => {
    unbind(wireUrl, false)
    // A pane never spawns windows: a popup would live OUTSIDE the
    // focus/guard arbitration and the dock. target=_blank and
    // window.open navigate the pane itself instead.
    contents.setWindowOpenHandler(({ url: openUrl }) => {
      if (/^https?:/.test(openUrl)) void contents.loadURL(openUrl)
      return { action: "deny" }
    })

    let wire: WebSocket
    try {
      // §12.8 reservation and tenancy: the wire STATES who hosts and
      // WHICH OFFER it fulfills — the machine admits only the reserved
      // offer and remembers the identity, so this shell's departed
      // views wait for it and a fallback bridge can never take a
      // desktop-reserved pane, in any scheduling order.
      wire = new WebSocket(`${wireUrl.replace(/^http/, "ws")}${wireUrl.includes("?") ? "&" : "?"}client=berry-desktop${offer === undefined ? "" : `&offer=${encodeURIComponent(offer)}`}`)
      await new Promise<void>((resolve, reject) => {
        wire.addEventListener("open", () => resolve())
        wire.addEventListener("error", () => reject(new Error("the machine's host wire refused the connection")))
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    wire.binaryType = "arraybuffer"

    let facade: CdpFacade
    try {
      facade = await attachFacade(contents, (text) => {
        if (wire.readyState === WebSocket.OPEN) wire.send(`0${text}`)
      })
    } catch (error) {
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
            if (control.status !== undefined) emit({ url: wireUrl, kind: "status", holder: control.status.holder ?? null })
            if (control.end !== undefined) unbind(wireUrl, true)
          } catch {}
        }
        return
      }
      const bytes = new Uint8Array(event.data as ArrayBuffer)
      if (bytes[0] === 0x30) facade.fromDriver(Buffer.from(bytes.subarray(1)).toString("utf8"))
    })
    wire.addEventListener("close", () => unbind(wireUrl, true))

    // The user's hand, sensed at the shell and STATED on §12.11's
    // split: real input (before-input-event) CLAIMS; holding OS focus
    // only states PRESENCE, which renews a standing claim and can
    // never create one — a freshly composited pane takes OS focus by
    // mounting, and a poll that claimed on it once blocked the model
    // as a fictional human hand; leaving releases.
    const sendFocus = (kind: "interacted" | "present" | "release"): void => {
      if (wire.readyState !== WebSocket.OPEN) return
      const focus = kind === "interacted" ? { interacted: true } : kind === "present" ? { present: true } : { present: false }
      wire.send(`1${JSON.stringify({ focus })}`)
    }
    let lastClaim = 0
    contents.on("before-input-event", () => {
      const now = Date.now()
      if (now - lastClaim > FOCUS_THROTTLE_MS) {
        lastClaim = now
        sendFocus("interacted")
      }
    })
    let wasFocused = false
    const focusTimer = setInterval(() => {
      let focused = false
      try {
        focused = contents.isFocused()
      } catch {
        return
      }
      if (focused) sendFocus("present")
      else if (wasFocused) sendFocus("release")
      wasFocused = focused
    }, FOCUS_POLL_MS)
    focusTimer.unref?.()

    // Every navigation — the user's own hand or the driver's — moves
    // the remembered address; in-page route changes count (an SPA's
    // address is its state too).
    if (session !== undefined && memory !== undefined) {
      const note = (_event: unknown, navigatedUrl: string): void => memory.remember(session.line, session.name, navigatedUrl)
      contents.on("did-navigate", note)
      contents.on("did-navigate-in-page", note)
    }

    // Death disconnects both ways: a destroyed guest (the element
    // left the DOM for good, the window closed) ends the wire and the
    // machine learns departure.
    contents.once("destroyed", () => unbind(wireUrl, false))

    bindings.set(wireUrl, {
      contents,
      wire,
      facade,
      dispose: (notify: boolean): void => {
        clearInterval(focusTimer)
        facade.close()
        try {
          wire.close()
        } catch {}
        if (notify) emit({ url: wireUrl, kind: "ended" })
      },
    })
    return { ok: true }
  }

  return {
    connect,
    wake: (session): string => {
      const remembered = session === undefined ? undefined : memory?.recall(session.line, session.name)
      return remembered ?? START_PAGE_URL
    },
    disposeAll: (): void => {
      for (const url of [...bindings.keys()]) unbind(url, false)
    },
  }
}
