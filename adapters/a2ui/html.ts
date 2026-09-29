import {parseA2UI} from './protocol.ts'
import {dataModel} from './data.ts'
import {mountA2UI} from './client.ts'
import {catalog, capabilities} from './catalog.ts'

export {catalog,capabilities}
export function a2uiHTML(bytes:Uint8Array):string {
  const snapshot=parseA2UI(bytes)
  const json=JSON.stringify(snapshot).replaceAll('<','\\u003c').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent interface</title><style>
:root{font:16px system-ui;color:#17212b;background:#f8fafb;color-scheme:light}body{margin:0;padding:24px}#a2ui-root{max-width:800px;margin:auto}.column{display:flex;flex-direction:column;gap:16px}.row{display:flex;flex-wrap:wrap;gap:16px;align-items:center}.card{background:white;border:1px solid #dde4e9;border-radius:14px;padding:20px}label{display:flex;flex-direction:column;gap:6px}input,textarea,button{font:inherit}input:not([type=checkbox]),textarea{padding:10px;border:1px solid #aab8c5;border-radius:8px}button{cursor:pointer;padding:10px 16px;border:1px solid #9aaeba;border-radius:8px;background:white;color:inherit}button.primary{background:#164d78;color:white}button.borderless{border:none;background:transparent}button:disabled{opacity:.5;cursor:default}footer{max-width:800px;margin:24px auto 0;padding-top:16px;border-top:1px solid #dde4e9}footer button{margin:4px}#a2ui-status{white-space:pre-wrap;overflow-wrap:anywhere}h1,h2,h3,h4,h5{margin:0}hr{width:100%;border:0;border-top:1px solid #dde4e9}
</style><main id="a2ui-root"></main><footer><button id="a2ui-save-draft" type="button">Save draft</button><button id="a2ui-load-draft" type="button">Load draft</button><button id="a2ui-recover" type="button" hidden>Recover pending action</button><p id="a2ui-status" role="status"></p></footer>
<script id="a2ui-state" type="application/json">${json}</script><script src="api/client.js"></script>
<script>(${mountA2UI.toString()})(JSON.parse(document.getElementById('a2ui-state').textContent),(${dataModel.toString()})());</script></html>`
}
