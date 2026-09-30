import {parseA2UI, type A2UISnapshot} from './protocol.ts'
import {dataModel} from './data.ts'
import {mountA2UI} from './client.ts'
import {catalog, capabilities} from './catalog.ts'

export {catalog,capabilities}
export function a2uiHTML(bytes:Uint8Array):string {
  return a2uiSnapshotHTML(parseA2UI(bytes))
}
export function a2uiSnapshotHTML(snapshot:A2UISnapshot):string {
  const json=JSON.stringify(snapshot).replaceAll('<','\\u003c').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent interface</title><style>
:root{font:15px/1.4667 system-ui;color:var(--berry-foreground,#1c1f26);background:transparent;color-scheme:light}*{box-sizing:border-box;scrollbar-color:var(--berry-scrollbar-thumb,#8a8f99) var(--berry-scrollbar-track,#f2f4f7);scrollbar-width:thin}body{display:flow-root;margin:0;padding:24px;overflow-wrap:anywhere}#a2ui-root{max-width:800px;margin:auto}.column{display:flex;flex-direction:column;gap:16px;min-width:0}.row{display:flex;flex-wrap:wrap;gap:16px;align-items:center;min-width:0}.card{background:var(--berry-card,#fff);border:1px solid var(--berry-border,#e3e7ee);border-radius:14px;padding:20px}label{display:flex;flex-direction:column;gap:6px}input,textarea,button{font:inherit;color:inherit;accent-color:var(--berry-primary,#1d6ef2)}input:not([type=checkbox]),textarea{max-width:100%;padding:10px;border:1px solid var(--berry-border,#e3e7ee);border-radius:8px;background:var(--berry-background,#fff)}button{cursor:pointer;padding:10px 16px;border:1px solid var(--berry-border,#e3e7ee);border-radius:8px;background:var(--berry-card,#fff)}button.primary{background:var(--berry-primary,#1d6ef2);color:var(--berry-primary-foreground,#fff)}button.borderless{border:none;background:transparent}button:disabled{opacity:.5;cursor:default}footer{max-width:800px;margin:24px auto 0;padding-top:16px;border-top:1px solid var(--berry-border,#e3e7ee)}footer button{margin:4px}#a2ui-status{white-space:pre-wrap;overflow-wrap:anywhere}#a2ui-status:empty{display:none}h1,h2,h3,h4,h5{margin:0}hr{width:100%;border:0;border-top:1px solid var(--berry-border,#e3e7ee)}
:root[data-inline=true] body{padding:4px}:root[data-inline=true] #a2ui-root>.card{border:0;border-radius:18px 18px 18px 5px;padding:14px}:root[data-inline=true] :is(#a2ui-save-draft,#a2ui-load-draft){display:none}:root[data-inline=true] footer{margin:0;border:0;padding:0 4px}:root[data-inline=true] footer:has(#a2ui-status:empty):has(#a2ui-recover[hidden]){display:none}
</style><main id="a2ui-root"></main><footer><button id="a2ui-save-draft" type="button">Save draft</button><button id="a2ui-load-draft" type="button">Load draft</button><button id="a2ui-recover" type="button" hidden>Recover pending action</button><p id="a2ui-status" role="status"></p></footer>
<script id="a2ui-state" type="application/json">${json}</script><script src="api/client.js"></script>
<script>(${mountA2UI.toString()})(JSON.parse(document.getElementById('a2ui-state').textContent),(${dataModel.toString()})());</script></html>`
}
