import { createElement } from "react"
import type { ReferenceLink } from "./screen-link.ts"

export type ProseProps = Readonly<{ html: string; onOpen?(link: ReferenceLink): void; onAttachment?(address: string): void }>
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
