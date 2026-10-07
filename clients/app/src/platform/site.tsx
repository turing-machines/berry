import {connectMcpApp} from './mcp-app.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import {Text, View} from 'react-native'
import type { Json } from '../../../../machine/memory/value.ts'
import {uiHeight,useUIAppearance} from '../ui-appearance.ts'
import {Button} from '../components/button.tsx'
import {useTheme} from '../theme.tsx'
import {formats} from './site-support.ts'
import {formatUnavailable} from '../presentation.ts'

export function SiteView({url, name, bridge, format, initial, onResize, inline=false}: {url: string; name: string; format?: string | undefined; inline?:boolean; initial?: Json | undefined; onResize?: ((height: number) => void) | undefined; bridge?: ((command: unknown) => Promise<Json>) | undefined}) {
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const {color} = useTheme()
  const unsupported = format === undefined ? undefined : formatUnavailable(format, formats)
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
  useEffect(() => {
    setLoadError('')
    document.current.loaded = false
    return window.berry?.onFrameFailure?.(failure => {
      if (failure.url !== url) return
      document.current.loaded = false
      setLoadError(`${failure.message} (${failure.code})`)
    })
  }, [url, attempt])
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
    if (!bridge || unsupported) return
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
  }, [url, attempt, bridge, format, initial, resize, unsupported])
  if (unsupported) return <Text accessibilityRole="alert" style={{color: color.secondary}}>{unsupported}</Text>
  // This iframe receives a scoped site URL, never the privileged API token.
  return <>{!!error && <Text accessibilityRole="alert" style={{color: color.danger, padding: 16}}>{error}</Text>}{!!loadError &&
    <View accessibilityRole="alert" style={{padding: 24, gap: 12, maxWidth: 640}}>
      <Text style={{color: color.ink, fontSize: 20, fontWeight: '600'}}>This interface could not open</Text>
      <Text style={{color: color.secondary, fontSize: 14, lineHeight: 21}}>The interface may be unavailable or may block embedding. Its server must allow the Berry client in its frame policy.</Text>
      <Text selectable style={{color: color.secondary, fontSize: 12}}>{loadError}</Text>
      <View style={{alignSelf: 'flex-start'}}><Button label="Retry interface" icon="refresh-outline" onPress={() => setAttempt(value => value + 1)} /></View>
    </View>}<iframe key={url + ':' + attempt} ref={frame} title={name} src={url} onLoad={() => {if (!loadError) {document.current.loaded = true; present()}}} referrerPolicy={format === 'mcp-app' ? 'origin' : 'no-referrer'}
    sandbox={format === 'mcp-app' ? 'allow-scripts allow-same-origin' : 'allow-scripts allow-same-origin allow-forms allow-downloads'}
    style={{border: 0, display: loadError ? 'none' : 'block', flex: 1, width: '100%', height: '100%', background: 'transparent'}} /></>
}
