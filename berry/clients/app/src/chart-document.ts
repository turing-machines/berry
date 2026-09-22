/** A chart as a document: our SVG (utils/chart-svg.ts) in a network-free page with one small script of our own, the
 * same on every platform. A finger or a pointer on a bar, point or slice shows its label and value; a tap tells
 * the parent `{press: {index, label, value}}`, which the card turns into the chart's press event. The model's
 * words never reach this script: labels and values are attributes the SVG generator escaped. */
export const chartDocument = (svg: string, colors: Readonly<{ background: string; ink: string; panel: string; border: string }>): string => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>html,body{margin:0;background:${colors.background};overflow:hidden;touch-action:manipulation}svg{width:100%;height:auto;display:block}.mark{cursor:pointer}.mark.lit{filter:brightness(1.15);stroke:${colors.ink};stroke-width:1.5}
#tip{position:fixed;display:none;pointer-events:none;background:${colors.panel};color:${colors.ink};border:1px solid ${colors.border};border-radius:8px;padding:4px 8px;font:12px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.15)}</style></head>
<body>${svg}<div id="tip" role="status"></div><script>(()=>{
const tip=document.getElementById("tip");let lit=null,timer=0;
const tell=m=>{if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(m));else parent.postMessage(m,"*")};
const show=(mark,x,y)=>{if(lit&&lit!==mark)lit.classList.remove("lit");lit=mark;mark.classList.add("lit");tip.textContent=mark.dataset.label+": "+mark.dataset.value;tip.style.display="block";
const w=tip.offsetWidth,h=tip.offsetHeight;tip.style.left=Math.max(4,Math.min(innerWidth-w-4,x-w/2))+"px";tip.style.top=Math.max(4,y-h-12)+"px";clearTimeout(timer);timer=setTimeout(hide,2500)};
const hide=()=>{tip.style.display="none";if(lit){lit.classList.remove("lit");lit=null}};
const at=e=>{const t=e.target;return t&&t.closest?t.closest(".mark"):null};
addEventListener("pointermove",e=>{const m=at(e);if(m)show(m,e.clientX,e.clientY);else if(e.pointerType==="mouse")hide()});
addEventListener("pointerdown",e=>{const m=at(e);if(!m)return hide();show(m,e.clientX,e.clientY);tell({press:{index:Number(m.dataset.i),label:m.dataset.label,value:m.dataset.value}})});
})()</script></body></html>`
