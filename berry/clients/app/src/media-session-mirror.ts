import { mediaSessions, mirrorOf, type MediaSessionStore } from "./media-session-store.ts"
import type { BerryShellApi } from "./shell.ts"

/** The session mirrored to the shell: every change goes out as a snapshot, and the shell's controls come back as the
 * store's own operations. The store stays the one owner of the microphone and the wire; the shell's bar is its
 * reflection, and "open" is the shell's own to answer. */
export const startMediaSessionMirror = (shell: BerryShellApi | undefined, store: MediaSessionStore = mediaSessions): (() => void) | undefined => {
  if (shell?.mediaSession === undefined) return undefined
  const tell = shell.mediaSession
  const report = (): void => tell(mirrorOf(store.snapshot()))
  const stop = store.subscribe(report)
  report()
  const unhear = shell.onMediaControl?.(action => {
    if (action === "stop") store.close()
    else if (action === "mute" || action === "unmute") store.mute(action === "mute")
  })
  return () => { stop(); unhear?.() }
}
