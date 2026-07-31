import { useEffect, useMemo, useRef } from 'react'

import { http } from './machine'
import type { Action } from './surface'

/**
 * The HTML escape hatch, web side: a sandboxed srcdoc iframe — scripts only,
 * no same-origin, so the page can compute and paint but cannot touch the
 * host. Its one way back is postMessage({action}), forwarded as a screen
 * event; the source window is checked so only our own frame is heard.
 */
export default function HtmlSurface({
  html,
  src,
  onAction,
}: {
  /** Inline page content (a self-declaring block), or… */
  html?: string
  /** …an address to load — a tape-hosted page, e.g. /blob/<hash>. */
  src?: string
  onAction: (a: Action) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)

  // Pages address the tape as /blob/<hash> (the DISPLAYS contract); inside a
  // srcdoc iframe relative URLs resolve against the app host, not the
  // kernel's port — so the driver injects the base. Where the machine lives
  // is the display's knowledge, never the page's. (A src-loaded page is
  // already served by the kernel's port; its relative URLs need no help.)
  const doc = useMemo(() => {
    if (html === undefined) return undefined
    const base = `<base href="${http()}/">`
    return /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (m) => m + base)
      : base + html
  }, [html])

  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const action = (e.data as any)?.action
      if (action && typeof action === 'object') onAction(action as Action)
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [onAction])

  return (
    <iframe
      ref={frame}
      {...(doc !== undefined ? { srcDoc: doc } : { src })}
      sandbox="allow-scripts"
      style={{ width: '100%', height: '100%', minHeight: 320, border: 0, display: 'block' }}
    />
  )
}
