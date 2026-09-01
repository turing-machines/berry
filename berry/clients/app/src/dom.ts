import { useEffect } from "react"

/** The DOM, where one stands: web has a document, native has none —
 * every platform touch in the client asks here instead of casting
 * globalThis on its own. */
export const documentOf = (): Document | undefined => (globalThis as { document?: Document }).document

/** The system's dark-scheme media query, where the platform has one. */
export const darkMedia = (): MediaQueryList | undefined =>
  (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")

/** The one keyboard subscription: a document-wide keydown for the
 * hook's lifetime — the shell's chords, a sheet's Escape, the viewer's
 * arrows. The handler's identity IS the subscription's: memoize it, or
 * it resubscribes per render (harmlessly). */
export const useKeydown = (onKey: (event: KeyboardEvent) => void): void => {
  useEffect(() => {
    const doc = documentOf()
    if (doc === undefined) return
    doc.addEventListener("keydown", onKey)
    return () => doc.removeEventListener("keydown", onKey)
  }, [onKey])
}
