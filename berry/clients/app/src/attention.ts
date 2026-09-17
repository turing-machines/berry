import { shellOf } from "./shell.ts"

/** The one thing a browser document says here, typed without the DOM library so a server test can read this module. */
type VisibleDocument = Readonly<{ visibilityState: string; addEventListener(name: "visibilitychange", listener: () => void): void; removeEventListener(name: "visibilitychange", listener: () => void): void }>
const documentOf = (): VisibleDocument | undefined => (globalThis as { document?: VisibleDocument }).document

/** The shell's word on attention, held as it comes. A desktop window hidden behind the tray keeps its page running
 * with background throttling off, which pins the page's own visibility to "visible", so there the shell's window
 * state is the one truth (desktop 2026-09-17: a summary delivered behind the tray made no notification, the page
 * counting itself looked at). In a browser the document's visibility is the truth. Until a shell has spoken the
 * person counts as present, so nothing is ever surfaced by mistake. */
let shellPresent: boolean | undefined
const shellListeners = new Set<(present: boolean) => void>()
let shellBound = false
const tell = (present: boolean): void => {
  if (present === shellPresent) return
  shellPresent = present
  for (const listener of shellListeners) listener(present)
}
const shellSpeaks = (): boolean => {
  const shell = shellOf()
  if (shell?.onAttention === undefined) return false
  if (!shellBound) {
    shellBound = true
    shell.onAttention(tell)
    void shell.attention?.().then(present => { if (shellPresent === undefined) tell(present) }).catch(() => undefined)
  }
  return true
}

/** Whether the person is looking at this client: its window on screen, the tab visible, the window neither
 * minimized nor hidden. Focus is not attention: a person reads a window they are not typing in, and a desktop
 * window shown at start is looked at before it is clicked. */
export const attentive = (): boolean => {
  if (shellSpeaks()) return shellPresent ?? true
  const document = documentOf()
  return document === undefined || document.visibilityState !== "hidden"
}

/** Reports every change of attention; the listener is told the current state at once. */
export const subscribeAttention = (listener: (attentive: boolean) => void): (() => void) => {
  let held = attentive()
  const notify = (): void => { const now = attentive(); if (now !== held) { held = now; listener(now) } }
  if (shellSpeaks()) {
    shellListeners.add(notify)
    listener(held)
    return () => { shellListeners.delete(notify) }
  }
  const document = documentOf()
  document?.addEventListener("visibilitychange", notify)
  listener(held)
  return () => { document?.removeEventListener("visibilitychange", notify) }
}
