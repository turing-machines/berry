import { documentOf } from "./dom.ts"

/** Whether the person is looking at this client: the tab is visible and the window has focus. Without a
 * document (a test, a server render) the person counts as present, so nothing is ever surfaced by mistake. */
export const attentive = (): boolean => {
  const document = documentOf()
  if (document === undefined) return true
  if (document.visibilityState === "hidden") return false
  return typeof document.hasFocus !== "function" || document.hasFocus()
}

/** Reports every change of attention; the listener is told the current state at once. */
export const subscribeAttention = (listener: (attentive: boolean) => void): (() => void) => {
  const document = documentOf()
  const window = (globalThis as { window?: Window }).window
  let held = attentive()
  const notify = (): void => { const now = attentive(); if (now !== held) { held = now; listener(now) } }
  document?.addEventListener("visibilitychange", notify)
  window?.addEventListener("focus", notify)
  window?.addEventListener("blur", notify)
  listener(held)
  return () => {
    document?.removeEventListener("visibilitychange", notify)
    window?.removeEventListener("focus", notify)
    window?.removeEventListener("blur", notify)
  }
}
