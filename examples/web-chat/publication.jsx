import {useEffect, useMemo, useRef, useState} from 'react'
import {Card, CardHeader, Text} from '@berry/ui'
import {a2uiSnapshotHTML, uiHeight, useUIAppearance} from '@berry/ui/web'

export function Publication({publication}) {
  const appearance = useUIAppearance(true)
  const frame = useRef(null)
  const [height, setHeight] = useState(150)
  const html = useMemo(() => publication.format === 'a2ui' && !publication.cancelled
    && a2uiSnapshotHTML(publication.document, publication.source.surface, []), [publication])
  const present = () => frame.current?.contentWindow?.postMessage({protocol: 'berry.ui.context/1', appearance}, '*')
  useEffect(() => {present()}, [appearance])
  useEffect(() => {
    if (!html) return
    const resize = event => {
      if (event.source === frame.current?.contentWindow && event.origin === 'null'
        && event.data?.protocol === 'berry.ui.resize/1' && Number.isFinite(event.data.height)) setHeight(uiHeight(event.data.height))
    }
    window.addEventListener('message', resize)
    return () => window.removeEventListener('message', resize)
  }, [html])
  return <section className="publication"><Card>
    <CardHeader title={publication.title} subtitle={<Text>{publication.fallback}</Text>} />
    {html && <iframe ref={frame} title={publication.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
      srcDoc={html} onLoad={present} style={{height}} />}
  </Card></section>
}
