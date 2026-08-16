import { WebContentsView } from "electron"
import type { BrowserWindow } from "electron"
import { attachFacade } from "./attach-pane.ts"
import type { AttachBridge } from "./attach-pane.ts"
import { SHELL_CAPABILITIES } from "./capabilities.ts"

/**
 * The attach-pane smoke: prove, inside the REAL shell, that a pane is
 * drivable through the per-pane CDP facade exactly as a foreign tool
 * would drive it — browser-level handshake, minted session, session
 * commands answered by the real debugger. The witness suite asserts
 * the `paneDriven` fact this returns.
 */

/** The harness guest for BERRY_SMOKE_WIRE: smoke runs without the
 * glass DOM, so the machine wire binds to a harness-owned view
 * through the SAME one bridge the product's webview guests use —
 * the binding mechanism is the SSOT; only the guest's source differs. */
export const smokeWireGuest = async (window: BrowserWindow, wireUrl: string, bridge: AttachBridge): Promise<Readonly<{ ok: boolean; error?: string }>> => {
  try {
    const pane = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:attach" } })
    window.contentView.addChildView(pane)
    pane.setBounds({ x: 0, y: 0, width: 480, height: 320 })
    await pane.webContents.loadURL("about:blank")
    return await bridge.connect(wireUrl, pane.webContents, undefined, SHELL_CAPABILITIES.attachOffer)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export const runAttachSmoke = async (window: BrowserWindow): Promise<boolean> => {
  try {
    const pane = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "persist:attach-smoke" } })
    window.contentView.addChildView(pane)
    pane.setBounds({ x: 0, y: 0, width: 480, height: 320 })
    await pane.webContents.loadURL("about:blank")

    const outputs: string[] = []
    const facade = await attachFacade(pane.webContents, (text) => outputs.push(text))
    const answered = async (id: number): Promise<{ result?: unknown; error?: unknown }> => {
      const deadline = Date.now() + 10_000
      for (;;) {
        for (const line of outputs) {
          const parsed = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown }
          if (parsed.id === id) return parsed
        }
        if (Date.now() > deadline) throw new Error(`no answer for ${id}: ${outputs.join(" | ")}`)
        await new Promise((tick) => setTimeout(tick, 50))
      }
    }

    facade.fromDriver('{"id":1,"method":"Browser.getVersion"}')
    const version = (await answered(1)).result as { product?: string }
    if (typeof version.product !== "string" || !version.product.startsWith("Chrome/")) return false

    facade.fromDriver('{"id":2,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}}')
    await answered(2)
    const attached = outputs
      .map((line) => JSON.parse(line) as { method?: string; params?: { sessionId?: string } })
      .find((parsed) => parsed.method === "Target.attachedToTarget")
    const sessionId = attached?.params?.sessionId
    if (typeof sessionId !== "string") return false

    facade.fromDriver(JSON.stringify({ id: 3, sessionId, method: "Page.navigate", params: { url: "data:text/html,<title>PANE-42</title>driven" } }))
    await answered(3)
    facade.fromDriver(JSON.stringify({ id: 4, sessionId, method: "Runtime.evaluate", params: { expression: "document.title", returnByValue: true } }))
    const evaluated = (await answered(4)).result as { result?: { value?: unknown } }
    facade.close()
    return evaluated.result?.value === "PANE-42"
  } catch {
    return false
  }
}
