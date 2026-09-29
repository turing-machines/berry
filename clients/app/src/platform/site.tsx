import { useEffect, useRef } from 'react'
import type { Json } from '../../../../machine/memory/value.ts'

export function SiteView({url, name, bridge}: {url: string; name: string; bridge?: ((command: unknown) => Promise<Json>) | undefined}) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    if (!bridge) return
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
  }, [url, bridge])
  // This iframe receives a scoped site URL, never the privileged API token.
  return <iframe ref={frame} title={name} src={url} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
    style={{border: 0, flex: 1, width: '100%', height: '100%', background: 'white'}} />
}
