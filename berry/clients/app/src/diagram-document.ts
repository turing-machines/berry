import { mermaid, panzoom } from "../assets/diagram-library.generated.cjs"
import { SERIES_COLORS } from "../../../utils/chart-svg.ts"
import { tokensOf, type ColorTokens, type Scheme } from "./palette.ts"

/** Mermaid's theme drawn from the Glass palette of the scheme, so a diagram sits in the app's own light or dark
 * and never on a white sheet of its own. Only variables Mermaid's base theme reads are set. */
const themeVariables = (tokens: ColorTokens, scheme: Scheme): Readonly<Record<string, string | boolean>> => ({
  darkMode: scheme === "dark",
  background: tokens.surface,
  fontFamily: "-apple-system, 'Segoe UI', Roboto, sans-serif",
  fontSize: "14px",
  primaryColor: tokens.accentSoft,
  primaryTextColor: tokens.ink,
  primaryBorderColor: tokens.accent,
  secondaryColor: tokens.panel,
  secondaryTextColor: tokens.ink,
  secondaryBorderColor: tokens.border,
  tertiaryColor: tokens.fill,
  tertiaryTextColor: tokens.ink,
  tertiaryBorderColor: tokens.border,
  lineColor: tokens.inkSecondary,
  textColor: tokens.ink,
  titleColor: tokens.ink,
  mainBkg: tokens.accentSoft,
  nodeBorder: tokens.accent,
  nodeTextColor: tokens.ink,
  clusterBkg: tokens.panel,
  clusterBorder: tokens.border,
  edgeLabelBackground: tokens.surface,
  noteBkgColor: tokens.panel,
  noteTextColor: tokens.ink,
  noteBorderColor: tokens.border,
  actorBkg: tokens.panel,
  actorBorder: tokens.border,
  actorTextColor: tokens.ink,
  actorLineColor: tokens.inkSecondary,
  signalColor: tokens.inkSecondary,
  signalTextColor: tokens.ink,
  labelBoxBkgColor: tokens.panel,
  labelBoxBorderColor: tokens.border,
  labelTextColor: tokens.ink,
  loopTextColor: tokens.ink,
  activationBkgColor: tokens.accentSoft,
  activationBorderColor: tokens.accent,
  sequenceNumberColor: tokens.onAccent,
  sectionBkgColor: tokens.panel,
  altSectionBkgColor: tokens.surface,
  sectionBkgColor2: tokens.fill,
  taskBkgColor: tokens.accentSoft,
  taskBorderColor: tokens.accent,
  taskTextColor: tokens.ink,
  taskTextLightColor: tokens.ink,
  taskTextDarkColor: tokens.ink,
  activeTaskBkgColor: tokens.accent,
  activeTaskBorderColor: tokens.accent,
  doneTaskBkgColor: tokens.panel,
  doneTaskBorderColor: tokens.border,
  gridColor: tokens.border,
  todayLineColor: tokens.danger,
  ...Object.fromEntries(SERIES_COLORS.map((held, at) => [`pie${at + 1}`, held])),
  pieTitleTextColor: tokens.ink,
  pieSectionTextColor: tokens.onAccent,
  pieLegendTextColor: tokens.ink,
  pieStrokeColor: tokens.surface,
  pieOuterStrokeColor: tokens.border,
  ...Object.fromEntries(SERIES_COLORS.map((held, at) => [`git${at}`, held])),
  gitBranchLabel0: tokens.onAccent,
  commitLabelColor: tokens.ink,
  commitLabelBackground: tokens.panel,
  tagLabelColor: tokens.ink,
  tagLabelBackground: tokens.panel,
  tagLabelBorder: tokens.border,
  attributeBackgroundColorOdd: tokens.surface,
  attributeBackgroundColorEven: tokens.panel,
})

/** Model text is only Mermaid data inside a network-free, opaque document, drawn in the scheme Glass shows. */
export function diagramDocument(source: string, interactive: boolean, scheme: Scheme): string {
  const tokens = tokensOf(scheme)
  const literal = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c")
  const script = (value: string) => value.replaceAll("</script", "<\\/script")
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; font-src 'none'">
<style>html,body{margin:0;height:100%;overflow:hidden;background:${tokens.surface};color:${tokens.ink};font:14px -apple-system,"Segoe UI",Roboto,sans-serif}body{display:flex;flex-direction:column}nav{display:${interactive ? "flex" : "none"};gap:12px;justify-content:center;padding:10px;background:${tokens.panel};border-bottom:1px solid ${tokens.border}}button{font:inherit;border:1px solid ${tokens.border};border-radius:8px;padding:6px 14px;cursor:pointer;background:${tokens.surface};color:${tokens.ink}}button:hover{border-color:${tokens.accent};color:${tokens.accent}}main{flex:1;min-height:0;overflow:hidden;position:relative;touch-action:none}#drawing{transform-origin:0 0;position:absolute}svg{max-width:none!important}#error{padding:20px;color:${tokens.inkSecondary}}a{pointer-events:none}</style></head>
<body><nav aria-label="Diagram controls"><button id="out" aria-label="Zoom out">−</button><button id="fit">Fit</button><button id="in" aria-label="Zoom in">+</button></nav><main><div id="drawing"></div><div id="error" role="status">Drawing diagram…</div></main>
<script>${script(mermaid)}</script><script>${script(panzoom)}</script><script>
(async()=>{
 const drawing=document.getElementById('drawing'),host=document.querySelector('main'),error=document.getElementById('error');
 try{
  mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',themeVariables:${literal(themeVariables(tokens, scheme))},suppressErrorRendering:true,maxTextSize:50000,maxEdges:500,htmlLabels:false});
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
