import { createElement } from "react"

export type ProseProps = Readonly<{ html: string; onScreen?(address: string): void; onAttachment?(address: string): void }>
export function ProseView({ html, onScreen, onAttachment }: ProseProps) {
  return createElement("div", { className: "doc", onClick: (event: React.MouseEvent) => {
    const link = (event.target as HTMLElement).closest?.("[data-screen], [data-media]")
    const address = link?.getAttribute("data-screen")
    if (address) { event.preventDefault(); onScreen?.(address) }
    const media = link?.getAttribute("data-media")
    if (media) { event.preventDefault(); onAttachment?.(media) }
  }, dangerouslySetInnerHTML: { __html: html } })
}
