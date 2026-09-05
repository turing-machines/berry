import { useEffect } from "react"

export const documentOf = (): Document | undefined => (globalThis as { document?: Document }).document
export const darkMedia = (): MediaQueryList | undefined =>
  (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")

export const useKeydown = (onKey: (event: KeyboardEvent) => void): void => {
  useEffect(() => {
    const document = documentOf()
    if (document === undefined) return
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onKey])
}
