import {connectMcpApp} from './mcp-app.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Json } from '../../../../machine/memory/value.ts'
import {uiHeight,useUIAppearance} from '../ui-appearance.ts'

export function SiteView({url, name, bridge, format, initial, onResize, inline=false}: {url: string; name: string; format?: string | undefined; inline?:boolean; initial?: Json | undefined; onResize?: ((height: number) => void) | undefined; bridge?: ((command: unknown) => Promise<Json>) | undefined}) {
  const [error, setError] = useState('')
  const frame = useRef<HTMLIFrameElement>(null)
  const document = useRef({url, loaded: false})
  if (document.current.url !== url) document.current = {url, loaded: false}
  const appearance=useUIAppearance(inline)
  const latest=useRef(appearance);latest.current=appearance
  const mcp=useRef<Awaited<ReturnType<typeof connectMcpApp>> | undefined>(undefined)
  const present=useCallback(()=>{
    if(format==='mcp-app')mcp.current?.present(appearance)
    else if (document.current.loaded) frame.current?.contentWindow?.postMessage({protocol:'berry.ui.context/1',appearance},new URL(url).origin)
  },[url,appearance,format])
  useEffect(present,[present])
  const resize = useCallback((height: number) => {
    if (Number.isFinite(height)) onResize?.(uiHeight(height))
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
      if (target) void connectMcpApp(target, url, bridge, initial, error => {if (!disposed) setError(error.message)}, resize,latest.current).then(value => {
        if (disposed) void value.close(); else {mcp.current=value;close=value.close;value.present(latest.current)}
      }).catch(value => {if (!disposed) setError(value instanceof Error ? value.message : 'MCP App connection failed')})
      return () => { disposed = true; mcp.current=undefined; void close?.() }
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
  return <>{!!error && <p role="alert">{error}</p>}<iframe key={url} ref={frame} title={name} src={url} onLoad={() => {document.current.loaded = true; present()}} referrerPolicy={format === 'mcp-app' ? 'origin' : 'no-referrer'}
    sandbox={format === 'mcp-app' ? 'allow-scripts allow-same-origin' : 'allow-scripts allow-same-origin allow-forms allow-downloads'}
    style={{border: 0, display:'block', flex: 1, width: '100%', height: '100%', background: 'transparent'}} /></>
}
