import { createElement } from "react"

export type DocumentFrameProps = Readonly<{ html: string; title: string }>

/** Document bytes execute no scripts; only our bundled reader runs in an opaque origin. */
export function DocumentFrame({ html, title }: DocumentFrameProps) {
  return createElement("iframe", { title, srcDoc: html, sandbox: "allow-scripts", referrerPolicy: "no-referrer", style: { width: "100%", height: "100%", border: 0 } })
}
