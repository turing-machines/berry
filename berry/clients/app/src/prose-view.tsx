import { createElement } from "react"
import type { ReferenceLink } from "./screen-link.ts"
import type { MenuPoint } from "./message-menu.tsx"

/** `onHold` is a long press on the words, for the message's menu. Here the words are the page's own elements and the
 * bubble around them hears the context menu itself; the phone's web view swallows its touches, so there the page tells. */
export type ProseProps = Readonly<{ html: string; onOpen?(link: ReferenceLink): void; onAttachment?(address: string): void; onHold?(at: MenuPoint): void }>
export function ProseView({ html, onOpen, onAttachment }: ProseProps) {
  return createElement("div", { className: "doc", onClick: (event: React.MouseEvent) => {
    const link = (event.target as HTMLElement).closest?.("[data-screen], [data-recording], [data-session], [data-media]")
    for (const kind of ["screen", "recording", "session"] as const) {
      const address = link?.getAttribute(`data-${kind}`)
      if (address) { event.preventDefault(); onOpen?.({ kind, address }); return }
    }
    const media = link?.getAttribute("data-media")
    if (media) { event.preventDefault(); onAttachment?.(media) }
  }, dangerouslySetInnerHTML: { __html: html } })
}
