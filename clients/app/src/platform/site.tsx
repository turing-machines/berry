import {connectMcpApp} from './mcp-app.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Json } from '../../../../machine/memory/value.ts'

export function SiteView({url, name, bridge, format, initial, onResize}: {url: string; name: string; format?: string | undefined; initial?: Json | undefined; onResize?: ((height: number) => void) | undefined; bridge?: ((command: unknown) => Promise<Json>) | undefined}) {
  const [error, setError] = useState('')
  const frame = useRef<HTMLIFrameElement>(null)
  const resize = useCallback((height: number) => {
    if (Number.isFinite(height)) onResize?.(Math.min(900, Math.max(80, Math.ceil(height))))
  }, [onResize])
  useEffect(() => {
    if (!onResize) return
    const receiveSize = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== new URL(url).origin
        || event.data?.protocol !== 'berry.ui.resize/1' || !Number.isFinite(event.data.height)) return
      resize(event.data.height)
    }
    window.addEventListener('message', receiveSize)
    return () => window.removeEventListener('message', receiveSize)
  }, [url, onResize, resize])
  useEffect(() => {
    setError('')
    if (!bridge) return
    if (format === 'mcp-app') {
      let disposed = false, close: (() => Promise<void>) | undefined
      const target = frame.current?.contentWindow
      if (target) void connectMcpApp(target, url, bridge, initial, error => {if (!disposed) setError(error.message)}, resize).then(value => {
        if (disposed) void value(); else close = value
      }).catch(value => {if (!disposed) setError(value instanceof Error ? value.message : 'MCP App connection failed')})
      return () => { disposed = true; void close?.() }
    }
    let pending = 0
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== new URL(url).origin
        || event.data?.protocol !== 'berry.ui/1' || event.ports.length !== 1) return
      const port = event.ports[0]!
      if (pending >= 32) { port.postMessage({error: 'UI bridge is busy; delivery is unconfirmed'}); port.close(); return }
      pending++
      void bridge(event.data.command).then(result => port.postMessage({result}), error => port.postMessage({error: error instanceof Error ? error.message : 'UI delivery is unconfirmed'}))
        .finally(() => { pending--; port.close() })
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [url, bridge, format, initial, resize])
  // This iframe receives a scoped site URL, never the privileged API token.
  return <>{!!error && <p role="alert">{error}</p>}<iframe ref={frame} title={name} src={url} referrerPolicy="no-referrer"
    sandbox={format === 'mcp-app' ? 'allow-scripts allow-same-origin' : 'allow-scripts allow-same-origin allow-forms allow-downloads'}
    style={{border: 0, flex: 1, width: '100%', height: '100%', background: 'white'}} /></>
}
