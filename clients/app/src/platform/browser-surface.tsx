import type {BrowserSurfaceProps} from './contracts.ts'
import { useEffect, useRef, useState } from 'react'

export const embeddedBrowserSupported = !!window.berry?.browser

// Page pixels never execute in the client renderer or inherit its credentials.
export function BrowserSurface(props: BrowserSurfaceProps) {
  return props.embedded ? <EmbeddedBrowser visible={props.visible} still={props.still} /> : <RemoteBrowser {...props} />
}

function EmbeddedBrowser({ visible, still }: { visible: boolean; still: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  // The native page draws above the document. While an area is selected, a
  // still taken while it is shown stands in for it, and the page is hidden.
  const [picture, setPicture] = useState<string>()
  useEffect(() => {
    const browser = window.berry?.browser
    if (!still || !browser) return
    let url: string | undefined, live = true
    void browser.still().then(bytes => {
      if (!live) return
      url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
      setPicture(url)
    }).catch(error => { if (live) setError(error instanceof Error ? error.message : 'The browser page could not be captured') })
    return () => { live = false; setPicture(undefined); if (url) URL.revokeObjectURL(url) }
  }, [still])
  useEffect(() => {
    const browser = window.berry?.browser
    if (!browser) { setError('This browser belongs to the desktop window.'); return }
    const element = root.current
    if (!element) return
    let disposed = false
    const update = () => {
      // A queued layout callback can outlive its mounted view. Ref detachment
      // precedes passive cleanup, so neither event ordering may read a null ref.
      if (disposed || !element.isConnected) return
      const rect = element.getBoundingClientRect()
      // The host converts CSS coordinates using the app renderer's zoom.
      void browser.present(visible && !picture && document.visibilityState === 'visible' && !document.querySelector('dialog:modal')
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null)
        .catch(error => { if (!disposed) setError(error instanceof Error ? error.message : 'Browser view failed') })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    window.addEventListener('berry:dialog', update)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      disposed = true; observer.disconnect()
      window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true)
      window.removeEventListener('berry:dialog', update)
      document.removeEventListener('visibilitychange', update)
      void browser.present(null).catch(() => {})
    }
  }, [visible, picture])
  return <div ref={root} data-testid="embedded-browser" style={{ flex: 1, minHeight: 0, background: '#fff' }}>
    {error && <p role="alert">{error}</p>}
    {picture && <img src={picture} alt="Browser page" draggable={false} style={{ display: 'block', width: '100%', height: '100%' }} />}
  </div>
}

function RemoteBrowser({ frame, disabled, send, resize }: BrowserSurfaceProps) {
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), image = useRef<HTMLImageElement>(null)
  const current = useRef({ frame, disabled, send, resize })
  current.current = { frame, disabled, send, resize }
  useEffect(() => {
    const element = root.current!
    const observer = new ResizeObserver(([entry]) => {
      if (entry) current.current.resize(Math.round(entry.contentRect.width), Math.round(entry.contentRect.height))
    })
    observer.observe(element)
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const { frame, disabled, send } = current.current
      const rect = image.current?.getBoundingClientRect()
      if (!frame || disabled || !rect) return
      const scale = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? frame.height : 1
      send({ action: 'wheel', pageId: frame.pageId, width: frame.width, height: frame.height,
        x: (event.clientX - rect.left) / rect.width * frame.width, y: (event.clientY - rect.top) / rect.height * frame.height,
        deltaX: Math.max(-2000, Math.min(2000, event.deltaX * scale)), deltaY: Math.max(-2000, Math.min(2000, event.deltaY * scale)) })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { observer.disconnect(); element.removeEventListener('wheel', wheel) }
  }, [])
  return <div ref={root} data-testid="browser-surface" style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', background: '#fff' }}>
    {frame && <img ref={image} src={`data:image/jpeg;base64,${frame.data}`} alt="Browser page" draggable={false}
      style={{ width: '100%', height: 'auto', display: 'block', cursor: disabled ? 'wait' : 'default' }}
      onContextMenu={event => event.preventDefault()}
      onClick={event => {
        if (disabled) return
        input.current?.focus({ preventScroll: true })
        const rect = event.currentTarget.getBoundingClientRect()
        send({ action: 'click', pageId: frame.pageId, width: frame.width, height: frame.height, button: 'left', count: Math.min(3, event.detail || 1),
          x: (event.clientX - rect.left) / rect.width * frame.width, y: (event.clientY - rect.top) / rect.height * frame.height })
      }} />}
    <textarea ref={input} aria-label="Browser keyboard" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
      disabled={disabled || !frame} style={{ position: 'absolute', width: 1, height: 1, opacity: 0, top: 0, left: 0, resize: 'none' }}
      onKeyDown={event => {
        if (!frame || event.nativeEvent.isComposing || ['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return
        // Native input/composition/paste inserts printable text. Keys represent
        // navigation and shortcuts; no synthetic replay after a failed request.
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return
        event.preventDefault()
        const key = [event.ctrlKey ? 'Control' : '', event.metaKey ? 'Meta' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', event.key === ' ' ? 'Space' : event.key].filter(Boolean).join('+')
        send({ action: 'key', pageId: frame.pageId, key })
      }}
      onChange={event => {
        if (!frame || (event.nativeEvent as InputEvent).isComposing) return
        const text = event.currentTarget.value
        event.currentTarget.value = ''
        if (text) send({ action: 'text', pageId: frame.pageId, text })
      }}
      onCompositionEnd={event => {
        if (frame && event.currentTarget.value) send({ action: 'text', pageId: frame.pageId, text: event.currentTarget.value })
        event.currentTarget.value = ''
      }} />
  </div>
}
