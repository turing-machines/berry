import { encodeBase64 } from "../../../utils/base64.ts"
import { main, worker } from "../assets/pdf-library.generated.cjs"
import { framedScrollbarCss, tokensOf } from "./palette.ts"

/** A local, passive PDF reader. File data never becomes HTML, script, a URL or account authority.
 * The pages stand one under the other and scroll as one document; the arrows step by page, the zoom rescales
 * every page; only pages near the view are drawn, so a long document costs a few canvases at a time. */
export function pdfDocument(bytes: Uint8Array): string {
  const literal = (text: string) => JSON.stringify(text).replaceAll("<", "\\u003c")
  // The reader stands on the media ground, dark in either theme, so it wears the dark palette: its ink, its fills and
  // the one scrollbar rule every framed document in Glass shares.
  const look = tokensOf("dark")
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'none'">
<style>*{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:${look.grip} transparent}${framedScrollbarCss(look.grip)}html,body{margin:0;height:100%;font:14px system-ui;background:${look.mediaGround};color:${look.overlayInk}}body{display:flex;flex-direction:column}nav{display:flex;align-items:center;justify-content:center;gap:12px;padding:10px;flex:none;color:${look.overlayMuted}}button{font:inherit;color:${look.overlayInk};background:${look.fill};border:0;border-radius:6px;padding:4px 10px;cursor:pointer}button:disabled{opacity:.4;cursor:default}main{flex:1;min-height:0;overflow:auto;padding:12px}.page{position:relative;margin:0 auto 12px;background:#fff;box-shadow:0 2px 12px ${look.shadow}}.page canvas{display:block;width:100%;height:100%}#error{padding:16px;color:${look.danger}}form{padding:10px;text-align:center}</style></head>
<body><nav><button id="previous" disabled aria-label="Previous page">‹</button><span id="page">Loading PDF…</span><button id="next" disabled aria-label="Next page">›</button><button id="out" aria-label="Zoom out">−</button><button id="fit" aria-label="Fit width">fit</button><button id="in" aria-label="Zoom in">+</button></nav>
<form id="password" hidden><label>Password <input id="secret" type="password" autocomplete="off"></label> <button>Unlock</button></form><div id="error" role="alert" hidden></div><main></main>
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
 const host=document.querySelector('main')
 let zoom=1,revision=0,current=1,queue=Promise.resolve()
 const pages=[]
 for(let number=1;number<=doc.numPages;number++){const box=document.createElement('div');box.className='page';const canvas=document.createElement('canvas');box.append(canvas);host.append(box);pages.push({number,box,canvas,base:undefined,drawn:0})}
 const first=await doc.getPage(1),baseline=first.getViewport({scale:1});first.cleanup()
 // Whole pixels, one short of the room: a fraction over the width brings a horizontal scrollbar under a fitted page.
 const width=()=>Math.max(80,Math.floor(host.clientWidth)-25)
 const scaleOf=base=>Math.max(.1,width()/base.width)*zoom
 // Every page box takes its size before it is drawn, so the document scrolls its whole length at once.
 const layout=()=>{
  revision++
  for(const page of pages){const base=page.base??baseline,scale=scaleOf(base);page.box.style.width=Math.floor(base.width*scale)+'px';page.box.style.height=Math.floor(base.height*scale)+'px';page.drawn=0;page.canvas.width=0;page.canvas.height=0}
  draw()
 }
 const draw=()=>{
  const selected=revision,top=host.scrollTop,bottom=top+host.clientHeight,margin=host.clientHeight*1.5
  for(const page of pages){
   const y=page.box.offsetTop,h=page.box.offsetHeight
   if(y+h<top-margin||y>bottom+margin){if(page.drawn){page.drawn=0;page.canvas.width=0;page.canvas.height=0}continue}
   if(page.drawn===selected)continue
   page.drawn=selected
   queue=queue.catch(()=>{}).then(async()=>{
    if(page.drawn!==selected||selected!==revision)return
    const source=await doc.getPage(page.number),base=source.getViewport({scale:1})
    page.base=base
    const viewport=source.getViewport({scale:scaleOf(base)}),ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(16000000/(viewport.width*viewport.height)))
    page.box.style.width=Math.floor(viewport.width)+'px';page.box.style.height=Math.floor(viewport.height)+'px'
    page.canvas.width=Math.ceil(viewport.width*ratio);page.canvas.height=Math.ceil(viewport.height*ratio)
    await source.render({canvas:page.canvas,viewport,transform:[ratio,0,0,ratio,0,0]}).promise
    source.cleanup();clearTimeout(deadline);indicate()
   }).catch(fail)
  }
 }
 // The page the indicator names is the one under the middle of the view.
 const indicate=()=>{
  const middle=host.scrollTop+host.clientHeight/2
  let named=1
  for(const page of pages)if(page.box.offsetTop<=middle)named=page.number
  current=named
  element('page').textContent=current+' / '+doc.numPages
  element('previous').disabled=current===1;element('next').disabled=current===doc.numPages
 }
 const go=number=>{const page=pages[number-1];if(page){host.scrollTo({top:page.box.offsetTop-12,behavior:'auto'});indicate();draw()}}
 element('previous').onclick=()=>go(Math.max(1,current-1))
 element('next').onclick=()=>go(Math.min(doc.numPages,current+1))
 const rescale=next=>{const held=current;zoom=next;layout();go(held)}
 element('in').onclick=()=>rescale(Math.min(3,zoom+.25))
 element('out').onclick=()=>rescale(Math.max(.5,zoom-.25))
 element('fit').onclick=()=>rescale(1)
 let scrolling
 host.addEventListener('scroll',()=>{indicate();clearTimeout(scrolling);scrolling=setTimeout(draw,60)},{passive:true})
 let resize
 new ResizeObserver(()=>{clearTimeout(resize);resize=setTimeout(layout,100)}).observe(host)
 layout()
 addEventListener('pagehide',()=>{void task.destroy();URL.revokeObjectURL(workerUrl);URL.revokeObjectURL(libraryUrl)},{once:true})
} catch(error){clearTimeout(deadline);fail(error)}
</script></body></html>`
}
