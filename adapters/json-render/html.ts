import {readDocument,clientBytes,styleBytes} from './catalog.ts'

// A sandboxed preview has no bridge, no storage, no network and no executable
// model content. It receives only catalog-validated snapshots from its parent.
export function jsonRenderPreviewFiles() {
  const html='<!doctype html><html data-preview="true"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css"><body><main id="ui-root" inert></main><script src="api/client.js"></script><script src="client.js"></script></body></html>'
  return {index:'/index.html',files:[{path:'/index.html',mimeType:'text/html',bytes:Buffer.from(html)},
    {path:'/client.js',mimeType:'text/javascript',bytes:clientBytes.slice()},
    {path:'/style.css',mimeType:'text/css',bytes:styleBytes.slice()}]}
}

export function jsonRenderFiles(bytes:Uint8Array) {
  const {spec,actions}=readDocument(bytes)
  const json=JSON.stringify(spec).replaceAll('<','\\u003c').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
  const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent interface</title><link rel="stylesheet" href="style.css"><main id="ui-root" inert></main><footer><button id="ui-save-draft">Save draft</button><button id="ui-load-draft">Load draft</button><button id="ui-recover" hidden>Recover pending action</button><p id="ui-status" role="status"></p></footer><script id="ui-spec" type="application/json">${json}</script><script src="api/client.js"></script><script src="client.js"></script></html>`
  return {index:'/index.html',actions,files:[{path:'/index.html',mimeType:'text/html',bytes:Buffer.from(html)},
    {path:'/client.js',mimeType:'text/javascript',bytes:clientBytes.slice()},
    {path:'/style.css',mimeType:'text/css',bytes:styleBytes.slice()}]}
}
