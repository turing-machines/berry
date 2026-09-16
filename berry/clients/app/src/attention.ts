import { documentOf } from "./dom.ts"

/** Whether the person is looking at this client: its window is on screen, the tab visible, the window neither
 * minimized nor covered whole (the browser reports a fully covered window as hidden). Focus is not attention: a
 * person reads a window they are not typing in, and a desktop window shown at start is looked at before it is
 * clicked. Without a document (a test, a server render) the person counts as present, so nothing is ever surfaced
 * by mistake. */
export const attentive = (): boolean => {
  const document = documentOf()
  return document === undefined || document.visibilityState !== "hidden"
}

/** Reports every change of attention; the listener is told the current state at once. */
export const subscribeAttention = (listener: (attentive: boolean) => void): (() => void) => {
  const document = documentOf()
  let held = attentive()
  const notify = (): void => { const now = attentive(); if (now !== held) { held = now; listener(now) } }
  document?.addEventListener("visibilitychange", notify)
  listener(held)
  return () => { document?.removeEventListener("visibilitychange", notify) }
}
