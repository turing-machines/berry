import mermaid from 'mermaid'

{
const input = JSON.parse(document.getElementById('input').textContent)
const output = document.getElementById('diagram'), status = document.getElementById('status')
const send = value => {
  const message = {channel: input.channel, ...value}
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message))
  else parent.postMessage(message, '*')
}
window.addEventListener('wheel', event => {
  // Native scroll chaining can reach the feed before our asynchronous reading
  // message. Hand off an edge gesture once, so its owner stops following first.
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1)
  const inside = output.contains(event.target), remaining = output.scrollHeight - output.clientHeight - output.scrollTop
  const consumes = inside && (delta < 0 ? output.scrollTop > 0 : remaining > 1)
  if (!window.ReactNativeWebView && !event.ctrlKey && delta && Number.isFinite(delta) && !consumes) {
    event.preventDefault()
    send({status: 'reading', scrollY: delta})
  } else send({status: 'reading'})
}, {passive: false})
window.addEventListener('touchstart', () => send({status: 'reading'}), {passive: true})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {event.preventDefault(); send({status: 'dismiss'})}
})
const palette=['surface','ink','secondary','border','accent','accentSoft','panel']
let appearance = {dark:input.dark,color:Object.fromEntries(palette.map(name=>[name,input.color[name]]))}, pending, rendering=false
let graph, width=640, height=320, zoom=1
const widthFit = () => Math.min(1, Math.max(0.01, (document.documentElement.clientWidth - 24) / width))
const resize = () => {
  if(!graph)return
  const fit=Math.min(widthFit(), Math.max(0.01, (window.innerHeight - 72) / height)), scale=fit*zoom
  graph.style.maxWidth='none';graph.style.width=`${width*scale}px`;graph.style.height=`${height*scale}px`
  document.getElementById('zoom').textContent=`${Math.round(scale*100)}%`
  send({status:'ready',width:width+24,height:Math.min(560,Math.max(160,height*widthFit()+72))})
}
document.getElementById('out').onclick=()=>{zoom=Math.max(0.5,zoom/1.25);resize()}
document.getElementById('in').onclick=()=>{zoom=Math.min(8,zoom*1.25);resize()}
document.getElementById('fit').onclick=()=>{zoom=1;resize();output.scrollTo(0,0)}
window.addEventListener('resize',resize)
output.addEventListener('click',event=>event.preventDefault())

// Appearance replaces neither this document nor its controls. Coalesce updates
// while Mermaid is rendering; keep focus, zoom and the human's reading position.
const draw=async()=>{
  if(rendering)return
  rendering=true
  while(pending){
    const {color,dark}=pending;pending=undefined
    try {
    const left=output.scrollLeft,top=output.scrollTop
    for(const [name,value] of Object.entries(color))document.documentElement.style.setProperty('--'+name,value)
    mermaid.initialize({startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
  maxTextSize: 32768, maxEdges: 250, theme: 'base',
  themeVariables: {darkMode: dark, background: color.surface, primaryColor: color.accentSoft,
    primaryTextColor: color.ink, primaryBorderColor: color.accent, secondaryColor: color.panel,
    tertiaryColor: color.surface, lineColor: color.secondary, textColor: color.ink,
    mainBkg: color.accentSoft, nodeBorder: color.accent, clusterBkg: color.panel, clusterBorder: color.border,
    edgeLabelBackground: color.surface, actorBkg: color.panel, actorTextColor: color.ink,
    signalColor: color.secondary, signalTextColor: color.ink, noteBkgColor: color.panel, noteTextColor: color.ink},
  fontFamily: 'system-ui, sans-serif', htmlLabels: false,
  secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'maxTextSize', 'maxEdges',
    'theme', 'themeCSS', 'themeVariables', 'fontFamily', 'htmlLabels', 'flowchart'],
  flowchart: {htmlLabels: false, useMaxWidth: true}})
  const {svg} = await mermaid.render('mermaid-diagram', input.source)
  output.innerHTML = svg
  // Prose diagrams never navigate or bind model-authored callbacks.
  for (const link of output.querySelectorAll('a')) {link.removeAttribute('href'); link.removeAttribute('xlink:href')}
  graph = output.querySelector('svg')
  if (!graph) throw Error('No diagram')
  const bounds = graph.viewBox.baseVal
  width=bounds.width||640;height=bounds.height||320
  status.hidden = true
  document.getElementById('controls').hidden = false
  resize()
  output.scrollTo(left,top)
} catch {
  graph=undefined
  output.replaceChildren()
  status.hidden=false
  document.getElementById('controls').hidden=true
  status.textContent = 'This diagram could not be rendered. Open Source to read or copy it.'
  send({status: 'error', width: 480, height: 160})
}
  }
  rendering=false
}
const present=value=>{
  if(value?.protocol!=='berry.diagram.appearance/1' || value.channel!==input.channel || typeof value.dark!=='boolean'
    || !value.color || palette.some(name=>typeof value.color[name]!=='string'
      || value.color[name].length>128 || !CSS.supports('color',value.color[name])))return
  const next={dark:value.dark,color:Object.fromEntries(palette.map(name=>[name,value.color[name]]))}
  if(JSON.stringify(appearance)===JSON.stringify(next))return
  appearance=next;pending=next;void draw()
}
window.addEventListener('message',event=>{if(event.source===parent)present(event.data)})
window.addEventListener('berry-diagram-appearance',event=>{if(window.ReactNativeWebView)present(event.detail)})
pending=appearance;void draw()
}
