import { useEffect, useState } from "react"
import { darkMedia, documentOf } from "./dom.ts"
import type { Scheme } from "./palette.ts"

/** The scheme the page shows now: the one pinned on the document, else the system's. */
export const schemeNow = (): Scheme => {
  const pinned = documentOf()?.documentElement.getAttribute("data-theme")
  return pinned === "light" || pinned === "dark" ? pinned : darkMedia()?.matches === true ? "dark" : "light"
}

/** The scheme as it changes: a document of Glass's own (a diagram, a chart) is drawn again in the new one, since a
 * frame's document sees none of the page's variables. */
export const useScheme = (): Scheme => {
  const [scheme, setScheme] = useState<Scheme>(schemeNow)
  useEffect(() => {
    const root = documentOf()?.documentElement
    const media = darkMedia()
    const follow = (): void => setScheme(schemeNow())
    const observer = root === undefined ? undefined : new MutationObserver(follow)
    if (root !== undefined) observer?.observe(root, { attributes: true, attributeFilter: ["data-theme"] })
    media?.addEventListener("change", follow)
    return () => { observer?.disconnect(); media?.removeEventListener("change", follow) }
  }, [])
  return scheme
}
