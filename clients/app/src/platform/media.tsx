import { useEffect, useState } from 'react'
import { MediaType } from '../../../../utils/media-type.ts'
import type {MediaSource} from './contracts.ts'
import { useStyle } from '../ui/style.tsx'

export function Media({ part, thumbnail = false }: { part: MediaSource['part']; thumbnail?: boolean }) {
  const { color, scaled } = useStyle()
  const mime = new MediaType(part.mediaType)
  const uri = 'raw' in part ? mime.dataURL(part.raw) : part.url
  const [text, setText] = useState('Loading preview…')
  const [failed, setFailed] = useState<string>()
  // SVG is textual XML, but its presentation is still an image. Select visual
  // media before the generic source-code preview, in galleries and the viewer.
  const textual = mime.type !== 'image' && mime.type !== 'video' && mime.type !== 'audio' && mime.textual
  const charset = mime.parameters.charset ?? 'utf-8'
  useEffect(() => {
    if (!textual) return
    const controller = new AbortController()
    void fetch(uri, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), credentials: 'omit' })
      .then(async response => {
        if (!response.ok || !response.body) throw new Error('Preview could not be loaded')
        const reader = response.body.getReader(), decoder = new TextDecoder(charset)
        let value = '', bytes = 0
        try {
          while (bytes <= 262144) {
            const chunk = await reader.read()
            if (chunk.done) break
            value += decoder.decode(chunk.value.subarray(0, 262144 - bytes), { stream: true })
            bytes += chunk.value.byteLength
          }
        } finally { await reader.cancel() }
        if (!controller.signal.aborted) setText(value + (bytes > 262144 ? '\nPreview limited. Download for the full file.' : ''))
      }).catch(() => { if (!controller.signal.aborted) setText('Preview could not be loaded. Download the file to open it.') })
    return () => controller.abort()
  }, [uri, textual, charset])
  if (textual) return <pre style={{ whiteSpace: 'pre-wrap', overflow: 'auto', padding: scaled(20), width: '100%', height: '100%', margin: 0, boxSizing: 'border-box', color: color.ink, background: color.surface }}>{text}</pre>
  if (failed === uri) return <p role="alert" style={{color: color.danger}}>This media could not be loaded. Its address may have expired or the format may be unsupported.</p>
  if (mime.type === 'image') return <img alt={part.filename ?? 'Image'} src={uri} onError={() => setFailed(uri)} style={{width:'100%',height:'100%',maxWidth: '100%', maxHeight: '100%', objectFit: thumbnail?'cover':'contain'}} />
  if (mime.type === 'video') return <video aria-label={part.filename ?? 'Video'} src={uri} onError={() => setFailed(uri)} controls={!thumbnail} muted={thumbnail} playsInline preload="metadata" style={{ width: '100%', height: '100%', maxWidth: '100%', maxHeight: '100%', objectFit: thumbnail ? 'cover' : 'contain' }} />
  if (mime.type === 'audio') return <audio aria-label={part.filename ?? 'Audio'} src={uri} onError={() => setFailed(uri)} controls preload="metadata" style={{ width: '100%', maxWidth: scaled(600) }} />
  if (mime.essence === 'application/pdf') return <iframe title={part.filename ?? 'PDF document'} src={uri} style={{ width: '100%', height: '100%', border: 0, background: color.surface }} />
  return <p style={{ color: color.ink, padding: scaled(24) }}>Download this file to open it in a compatible application.</p>
}
