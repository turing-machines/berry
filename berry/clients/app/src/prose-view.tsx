import { Fragment, useMemo } from "react"
import type { ReferenceLink } from "./screen-link.ts"
import type { MenuPoint } from "./message-menu.tsx"
import { ProseContent } from "./prose-content"
import { Diagram } from "./diagram"

export type ProseProps = Readonly<{ html: string; onOpen?(link: ReferenceLink): void; onAttachment?(address: string): void; onHold?(at: MenuPoint): void }>

/** Diagrams are passive local documents; the platform only adapts the surrounding prose. */
export function ProseView(props: ProseProps) {
  const parts = useMemo(() => props.html.split(/<figure data-diagram="([^"]*)"><\/figure>/g), [props.html])
  return <>{parts.map((part, index) => <Fragment key={index}>{index % 2
    ? <Diagram source={decodeURIComponent(part)} />
    : part && <ProseContent {...props} html={part} />}</Fragment>)}</>
}
