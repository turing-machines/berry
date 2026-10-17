import {connectMcpApp} from './mcp-app.ts'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {ActivityIndicator, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {SiteViewProps} from './contracts.ts'
import {uiHeight,useOpenedReferences,useUIAppearance} from '../ui-appearance.ts'
import {Button} from '../ui/button.tsx'
import {useStyle} from '../ui/style.tsx'
import {formats} from './site-support.ts'
import {formatUnavailable} from '../presentation.ts'

export function SiteView({url, name, bridge, format, initial, onResize, onReady, inert=false, inline=false}: SiteViewProps) {
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const {color, scaled, font} = useStyle()
  const unsupported = format === undefined ? undefined : formatUnavailable(format, formats)
  // The frame's name lets the desktop ask its page what it shows at a point.
  const frame = useRef<HTMLIFrameElement>(null), frameName = 'berry-site' + useId()
  const document = useRef({url, loaded: false})
  if (document.current.url !== url) document.current = {url, loaded: false}
  const appearance=useUIAppearance(inline),opened=useOpenedReferences()
  const latest=useRef(appearance);latest.current=appearance
  const ready=useRef(onReady);ready.current=onReady
  const delivery=useRef({bridge,onResize,initial});delivery.current={bridge,onResize,initial}
  const hasBridge=bridge!==undefined
  const mcp=useRef<Awaited<ReturnType<typeof connectMcpApp>> | undefined>(undefined)
  const present=useCallback(()=>{
    if(format==='mcp-app')mcp.current?.present(appearance)
    else if (document.current.loaded) frame.current?.contentWindow?.postMessage({protocol:'berry.ui.context/1',appearance,inert,opened},new URL(url).origin)
  },[url,appearance,format,inert,opened])
  useLayoutEffect(present,[present])
  useEffect(() => {
    setLoadError('')
    setLoaded(false)
    document.current.loaded = false
    return window.berry?.onFrameFailure?.(failure => {
      if (failure.url !== url) return
      document.current.loaded = false
      setLoadError(`${failure.message} (${failure.code})`)
    })
  }, [url, attempt])
  const resize = useCallback((height: number) => {
    if (Number.isFinite(height)) {delivery.current.onResize?.(uiHeight(height));ready.current?.()}
  }, [])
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
    if (!hasBridge || unsupported) return
    // One document owns one protocol handshake. Callback/observation refreshes
    // must not reconnect an already initialized App; dispatch still reads the
    // current authority-bearing handler. Initial data is pinned by the site URL.
    const send=async(command:unknown)=>{
      if(!delivery.current.bridge)throw Error('UI action storage is unavailable; nothing was sent')
      return delivery.current.bridge(command)
    }
    if (format === 'mcp-app') {
      let disposed = false, close: (() => Promise<void>) | undefined
      const target = frame.current?.contentWindow
      if (target) void connectMcpApp(target, url, send, delivery.current.initial, error => {if (!disposed) setError(error.message)}, resize,latest.current).then(value => {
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
      void send(event.data.command).then(result => port.postMessage({result}), error => port.postMessage({error: error instanceof Error ? error.message : 'UI delivery is unconfirmed'}))
        .finally(() => { pending--; port.close() })
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [url, attempt, hasBridge, format, resize, unsupported])
  if (unsupported) return <Text accessibilityRole="alert" style={{color: color.secondary}}>{unsupported}</Text>
  // This iframe receives a scoped site URL, never the privileged API token.
  return <>{!!error && <Text accessibilityRole="alert" style={{color: color.danger, padding: scaled(16)}}>{error}</Text>}{!!loadError &&
    <View accessibilityRole="alert" style={{padding: scaled(24), gap: scaled(12), maxWidth: scaled(640)}}>
      <Text style={{color: color.ink, fontSize: scaled(20), fontWeight: font.weight.semibold}}>This interface could not open</Text>
      <Text style={{color: color.secondary, fontSize: scaled(14), lineHeight: scaled(21)}}>The interface may be unavailable or may block embedding. Its server must allow the Berry client in its frame policy.</Text>
      <Text selectable style={{color: color.secondary, fontSize: scaled(12)}}>{loadError}</Text>
      <View style={{alignSelf: 'flex-start'}}><Button label="Retry interface" icon="refresh" onPress={() => setAttempt(value => value + 1)} /></View>
    </View>}<View style={{flex: 1, minHeight: 0, display: loadError ? 'none' : 'flex'}}>
    {/* A frame stays transparent until its page paints: the person sees the
        page opening behind it, never an empty white panel. */}
    {!loaded && <View pointerEvents="none" style={{position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center'}}>
      <ActivityIndicator accessibilityLabel={'Opening ' + name} color={color.accent} />
    </View>}
    <iframe key={url + ':' + attempt} ref={frame} name={frameName} inert={inert} title={name} src={url} onLoad={() => {if (!loadError) {document.current.loaded = true; setLoaded(true); present();if(!onResize)ready.current?.()}}} referrerPolicy={format === 'mcp-app' ? 'origin' : 'no-referrer'}
    sandbox={format === 'mcp-app' ? 'allow-scripts allow-same-origin' : 'allow-scripts allow-same-origin allow-forms allow-downloads'}
    style={{border: 0, display: 'block', flex: 1, width: '100%', height: '100%', background: 'transparent'}} /></View></>
}
