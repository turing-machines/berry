import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {diagramDocument} from '../diagram.ts'
import {useStyle} from '../ui/style.tsx'
import {useEmbeddedHeight} from '../embedded-height.ts'
import {setStringAsync} from './clipboard.ts'
import {Dialog} from './dialog'
import {diagramScript} from '../generated/diagram-assets.ts'

function Preview({source, expanded = false, dismiss}: {source: string; expanded?: boolean; dismiss?: () => void}) {
  const {theme, color, scaled} = useStyle(), frame = useRef<HTMLIFrameElement>(null)
  const host = useRef<HTMLDivElement>(null), [visible, setVisible] = useState(expanded)
  const channel = useMemo(() => crypto.randomUUID(), [source])
  const appearance = useRef({theme,color});appearance.current={theme,color}
  const present = useCallback(() => frame.current?.contentWindow?.postMessage({protocol:'berry.diagram.appearance/1',channel,dark:theme==='dark',color},'*'),[channel,theme,color])
  const [document, setDocument] = useState(''), [height, setHeight] = useEmbeddedHeight('diagram:' + source, 280), [width, setWidth] = useState(640), [error, setError] = useState('')
  const [documentReady, setDocumentReady] = useState(false)
  useEffect(() => {
    if (visible) return
    const observer = new IntersectionObserver(entries => {if (entries.some(entry => entry.isIntersecting)) setVisible(true)}, {rootMargin: '200px'})
    if (host.current) observer.observe(host.current)
    return () => observer.disconnect()
  }, [visible])
  useEffect(() => {
    if (!visible) return
    let active = true
    setDocument(''); setError(''); setDocumentReady(false)
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.channel !== channel) return
      if (event.data.status === 'dismiss') {dismiss?.(); return}
      if (event.data.status === 'reading') {
        const scrollY = event.data.scrollY
        frame.current?.dispatchEvent(new CustomEvent('berry:reading', {bubbles: true,
          detail: typeof scrollY === 'number' && Number.isFinite(scrollY) ? scrollY : 0}))
        return
      }
      if (event.data.status !== 'ready' && event.data.status !== 'error') return
      setDocumentReady(true)
      clearTimeout(timeout)
      if (typeof event.data.height === 'number' && Number.isFinite(event.data.height)) setHeight(Math.max(160, Math.min(560, event.data.height)))
      if (typeof event.data.width === 'number' && Number.isFinite(event.data.width)) setWidth(Math.max(240, Math.min(4096, event.data.width)))
    }
    window.addEventListener('message', receive)
    const timeout = setTimeout(() => {if (active) {setDocument(''); setError('The diagram took too long to draw. Its source is available.')}}, 15000)
    try {
      const {theme,color}=appearance.current
      setDocument(diagramDocument(source, theme === 'dark', channel, color, {url: new URL(diagramScript, window.location.origin).href}))
    } catch {
      clearTimeout(timeout)
      if (active) setError('This diagram cannot be previewed. Its complete source is available.')
    }
    return () => {active = false; clearTimeout(timeout); window.removeEventListener('message', receive)}
  }, [source, channel, visible, dismiss])
  useEffect(present,[present])
  if (error) return <p role="status" style={{padding: scaled(16)}}>{error}</p>
  // The drawing's natural width sizes its card and widens its answer, up to the
  // conversation width; a caption wider than the drawing still has no gap.
  return <div ref={host} style={{minHeight: scaled(160), position: 'relative', ...(expanded ? {} : {width, minWidth: '100%', maxWidth: '100%'})}}>
    {!!document && !documentReady && <p role="status" style={{position: 'absolute', margin: 0, padding: scaled(16)}}>Drawing diagram…</p>}
    {document ? <iframe ref={frame} title="Mermaid diagram" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={document} onLoad={present}
    // Before the document installs its gesture handler, let the feed receive
    // input directly; native iframe chaining cannot report reading intent.
    // Transparent, not visibility:hidden: Chromium may stop rendering a hidden
    // cross-origin frame, and then the diagram never finishes drawing.
    style={{display: 'block', border: 0, width: '100%', height: expanded ? 'min(65dvh, 720px)' : height,
      background: color.fill, colorScheme: theme, opacity: documentReady ? 1 : 0,
      pointerEvents: documentReady ? 'auto' : 'none'}} /> : <p role="status" style={{padding: scaled(16)}}>Drawing diagram…</p>}</div>
}

export function Diagram({source, complete}: {source: string; complete: boolean}) {
  const {color, radius, scaled} = useStyle(), [showSource, setShowSource] = useState(false), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  const dismiss = useCallback(() => setExpanded(false), [])
  const button = {minHeight: scaled(44), padding: `0 ${scaled(12)}px`, font: 'inherit', fontSize: scaled(12), background: 'none', border: 0, cursor: 'pointer', color: color.secondary}
  return <figure aria-label="Mermaid diagram" style={{margin: '12px 0', width: 'fit-content', maxWidth: '100%', border: `1px solid ${color.border}`, borderRadius: radius(12), overflow: 'hidden', background: color.fill}}>
    <figcaption style={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', padding: '0 6px 0 14px', gap: scaled(4), color: color.secondary, fontSize: scaled(12)}}>
      <span style={{flex: 1}}>Diagram</span><span role="status">{message}</span>
      <button type="button" style={button} aria-pressed={showSource} onClick={() => setShowSource(!showSource)}>{showSource ? 'Diagram' : 'Source'}</button>
      <button type="button" style={button} aria-label="Copy diagram source" onClick={() => {void setStringAsync(source).then(ok => setMessage(ok ? 'Copied' : 'Select the source to copy it.')).catch(() => setMessage('Select the source to copy it.'))}}>Copy</button>
      {complete && <button type="button" style={button} aria-label="Expand diagram" onClick={() => setExpanded(true)}>Expand</button>}
    </figcaption>
    {showSource ? <pre tabIndex={0} aria-label="Mermaid source" style={{padding: scaled(14), margin: 0, overflowX: 'auto', fontSize: scaled(13), lineHeight: 1.6}}><code>{source}</code></pre>
      : complete ? <Preview source={source} /> : <p role="status" style={{padding: scaled(16), margin: 0}}>The diagram will appear when the answer is complete.</p>}
    {expanded && <Dialog title="Diagram" wide close={dismiss}><Preview source={source} expanded dismiss={dismiss} /></Dialog>}
  </figure>
}
