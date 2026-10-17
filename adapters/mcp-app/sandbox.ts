import {scrollbars} from '../../utils/html.ts'

// The web protocol requires a host-owned proxy between the host and the View.
// This code has no machine credentials. Only the selected parent/window pair
// may supply the resource; the child can forward protocol messages, not setup.
export const sandboxHTML = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{border:0;margin:0;width:100%;height:100%;display:block}</style></head><body><script>
(() => {
  const parentURL = new URL(document.referrer), host = parentURL.origin
  if (parentURL.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(parentURL.hostname) || parent === window) return
  const view = document.createElement('iframe')
  view.title = 'MCP App'
  view.sandbox = 'allow-scripts allow-same-origin'
  document.body.append(view)
  let loaded = false
  const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-src 'none'; worker-src 'none'"
  addEventListener('message', event => {
    if (event.source === parent && event.origin === host) {
      if (event.data?.method === 'ui/notifications/sandbox-resource-ready') {
        if (loaded || typeof event.data.params?.html !== 'string') return
        loaded = true
        clearInterval(ready)
        // A processed meta CSP cannot be relaxed by deleting its DOM node.
        // Host scrollbars by default, colored from the standardized variables the View
        // applies; the View's own scrollbar styles come later and win.
        const prefix = '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + csp + '"><base href="' + location.href.split('?')[0] + '">'
          + '<style>' + ${JSON.stringify(':root{--berry-scrollbar-thumb:var(--color-text-tertiary);--berry-scrollbar-track:var(--color-background-tertiary);--berry-scrollbar-hover:var(--color-text-secondary);--berry-scrollbar-radius:var(--border-radius-md)}' + scrollbars)} + '</style>'
        const doc = view.contentDocument
        doc.open(); doc.write(prefix + event.data.params.html); doc.close()
      } else if (loaded) view.contentWindow.postMessage(event.data, location.origin)
    } else if (loaded && event.source === view.contentWindow && event.origin === location.origin) {
      if (event.data?.method?.startsWith('ui/notifications/sandbox-')) return
      parent.postMessage(event.data, host)
    }
  })
  let attempts = 0
  const announce = () => {
    if (++attempts > 120) { clearInterval(ready); return }
    parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/sandbox-proxy-ready',params:{}},host)
  }
  const ready = setInterval(announce, 250)
  announce()
})()
</script></body></html>`
