import { encodeBase64 } from "../../../utils/base64.ts"
import { main, worker } from "../assets/pdf-library.generated.cjs"

/** A local, passive PDF reader. File data never becomes HTML, script, a URL or account authority. */
export function pdfDocument(bytes: Uint8Array): string {
  const literal = (text: string) => JSON.stringify(text).replaceAll("<", "\\u003c")
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'none'">
<style>*{box-sizing:border-box}html,body{margin:0;height:100%;font:14px system-ui;background:#242428;color:#fafafa}body{display:flex;flex-direction:column}nav{display:flex;align-items:center;justify-content:center;gap:12px;padding:10px;flex-wrap:wrap}button,input{font:inherit;padding:7px;border:1px solid #666;border-radius:6px;background:#34343a;color:inherit}button:disabled{opacity:.4}main{flex:1;min-height:0;overflow:auto;text-align:center;padding:10px}canvas{background:white;max-width:none}#error{padding:18px;white-space:pre-wrap}form{padding:16px;text-align:center}</style></head>
<body><nav><button id="previous" disabled aria-label="Previous page">‹</button><span id="page">Loading PDF…</span><button id="next" disabled aria-label="Next page">›</button><button id="out" aria-label="Zoom out">−</button><button id="fit">Fit</button><button id="in" aria-label="Zoom in">+</button></nav>
<form id="password" hidden><label>Password <input id="secret" type="password" autocomplete="off"></label> <button>Unlock</button></form><div id="error" role="alert" hidden></div><main><canvas hidden></canvas></main>
<script type="module">
const element=id=>document.getElementById(id)
const fail=error=>{element('error').hidden=false;element('error').textContent=error?.message||String(error);element('page').textContent='PDF could not be displayed'}
const deadline=setTimeout(()=>fail(new Error('PDF preview timed out. Close the viewer and retry, or download the file.')),30000)
try {
 const moduleUrl=text=>URL.createObjectURL(new Blob([text],{type:'text/javascript'}))
 const workerUrl=moduleUrl(${literal(worker)})
 const libraryUrl=moduleUrl(${literal(main)})
 const pdf=await import(libraryUrl)
 pdf.GlobalWorkerOptions.workerSrc=workerUrl
 // Module worker handshakes can hang in opaque frames and Android WebViews.
 // The supported same-thread worker has one bounded canvas and no external I/O.
 globalThis.pdfjsWorker=await import(workerUrl)
 const data=Uint8Array.from(atob(${literal(encodeBase64(bytes))}),c=>c.charCodeAt(0))
 const task=pdf.getDocument({data,isEvalSupported:false,useWasm:false,isOffscreenCanvasSupported:false,isImageDecoderSupported:false})
 task.onPassword=update=>{clearTimeout(deadline);element('password').hidden=false;element('password').onsubmit=event=>{event.preventDefault();update(element('secret').value);element('secret').value='';element('password').hidden=true}}
 const doc=await task.promise
 let page=1,zoom=1,revision=0,rendering=Promise.resolve()
 const canvas=document.querySelector('canvas'),host=document.querySelector('main')
 const draw=()=>{
  const selected=++revision
  rendering=rendering.catch(()=>{}).then(async()=>{
   if(selected!==revision)return
   const source=await doc.getPage(page),base=source.getViewport({scale:1})
   const scale=Math.max(.1,(host.clientWidth-24)/base.width)*zoom
   const viewport=source.getViewport({scale}),ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16000000/(viewport.width*viewport.height)))
   canvas.width=Math.ceil(viewport.width*ratio);canvas.height=Math.ceil(viewport.height*ratio)
   canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px'
   await source.render({canvas,viewport,transform:[ratio,0,0,ratio,0,0]}).promise
   source.cleanup();canvas.hidden=false;clearTimeout(deadline)
   element('page').textContent=page+' / '+doc.numPages
   element('previous').disabled=page===1;element('next').disabled=page===doc.numPages
  }).catch(fail)
 }
 element('previous').onclick=()=>{if(page>1){page--;draw()}}
 element('next').onclick=()=>{if(page<doc.numPages){page++;draw()}}
 element('in').onclick=()=>{zoom=Math.min(3,zoom+.25);draw()}
 element('out').onclick=()=>{zoom=Math.max(.5,zoom-.25);draw()}
 element('fit').onclick=()=>{zoom=1;draw()}
 let resize
 new ResizeObserver(()=>{clearTimeout(resize);resize=setTimeout(draw,100)}).observe(host)
 draw()
 addEventListener('pagehide',()=>{void task.destroy();URL.revokeObjectURL(workerUrl);URL.revokeObjectURL(libraryUrl)},{once:true})
} catch(error){clearTimeout(deadline);fail(error)}
</script></body></html>`
}
