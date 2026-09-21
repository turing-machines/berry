import { mermaid, panzoom } from "../assets/diagram-library.generated.cjs"

/** Model text is only Mermaid data inside a network-free, opaque document. */
export function diagramDocument(source: string, interactive: boolean): string {
  const literal = (value: string) => JSON.stringify(value).replaceAll("<", "\\u003c")
  const script = (value: string) => value.replaceAll("</script", "<\\/script")
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; font-src 'none'">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff;color:#222;font:14px system-ui}body{display:flex;flex-direction:column}nav{display:${interactive ? "flex" : "none"};gap:12px;justify-content:center;padding:10px}button{font:inherit;border:0;border-radius:6px;padding:6px 14px;cursor:pointer}main{flex:1;min-height:0;overflow:hidden;position:relative;touch-action:none}#drawing{transform-origin:0 0;position:absolute}svg{max-width:none!important}#error{padding:20px}a{pointer-events:none}</style></head>
<body><nav aria-label="Diagram controls"><button id="out" aria-label="Zoom out">−</button><button id="fit">Fit</button><button id="in" aria-label="Zoom in">+</button></nav><main><div id="drawing"></div><div id="error" role="status">Drawing diagram…</div></main>
<script>${script(mermaid)}</script><script>${script(panzoom)}</script><script>
(async()=>{
 const drawing=document.getElementById('drawing'),host=document.querySelector('main'),error=document.getElementById('error');
 try{
  mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'default',suppressErrorRendering:true,maxTextSize:50000,maxEdges:500,htmlLabels:false});
  const source=${literal(source)};if(source.length>50000)throw new Error('Diagram is too large');
  const result=await mermaid.render('diagram',source);drawing.innerHTML=result.svg;
  const svg=drawing.querySelector('svg'),box=svg.viewBox.baseVal;
  const width=box.width||svg.getBoundingClientRect().width,height=box.height||svg.getBoundingClientRect().height;
  svg.setAttribute('width',width);svg.setAttribute('height',height);drawing.style.width=width+'px';drawing.style.height=height+'px';error.hidden=true;
  const control=panzoom(drawing,{maxZoom:20,minZoom:.01,bounds:false,smoothScroll:false,zoomDoubleClickSpeed:1});
  const fit=()=>{const scale=Math.min((host.clientWidth-24)/width,(host.clientHeight-24)/height,2);control.zoomAbs(0,0,Math.max(.01,scale));control.moveTo((host.clientWidth-width*scale)/2,(host.clientHeight-height*scale)/2)};
  const zoom=factor=>control.smoothZoom(host.clientWidth/2,host.clientHeight/2,factor);
  document.getElementById('fit').onclick=fit;document.getElementById('in').onclick=()=>zoom(1.4);document.getElementById('out').onclick=()=>zoom(1/1.4);
  new ResizeObserver(fit).observe(host);fit();${interactive ? "" : "control.pause();"}
 }catch(e){drawing.replaceChildren();error.hidden=false;error.textContent='This diagram could not be drawn. Its description may be incomplete.'}
})();</script></body></html>`
}
