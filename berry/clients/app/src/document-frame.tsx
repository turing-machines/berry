import { createElement, useEffect, useRef } from "react"

export type DocumentFrameProps = Readonly<{ html: string; title: string; onMessage?(data: unknown): void }>

/** Document bytes execute no scripts of the model's; only our bundled reader runs in an opaque origin. A document
 * that has something to tell, a chart's tap, posts it to its parent, and only that frame's window is heard. */
export function DocumentFrame({ html, title, onMessage }: DocumentFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    if (onMessage === undefined) return
    const receive = (event: MessageEvent): void => { if (event.source === frame.current?.contentWindow) onMessage(event.data) }
    window.addEventListener("message", receive)
    return () => window.removeEventListener("message", receive)
  }, [onMessage])
  return createElement("iframe", { ref: frame, title, srcDoc: html, sandbox: "allow-scripts", referrerPolicy: "no-referrer", style: { width: "100%", height: "100%", border: 0 } })
}
