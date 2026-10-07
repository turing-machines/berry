import mermaid from 'mermaid'

void (async () => {
const input = JSON.parse(document.getElementById('input').textContent)
const output = document.getElementById('diagram'), status = document.getElementById('status')
const send = value => {
  const message = {channel: input.channel, ...value}
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message))
  else parent.postMessage(message, '*')
}
window.addEventListener('wheel', () => send({status: 'reading'}), {passive: true})
window.addEventListener('touchstart', () => send({status: 'reading'}), {passive: true})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') {event.preventDefault(); send({status: 'dismiss'})}
})
const color = input.color
mermaid.initialize({startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true,
  maxTextSize: 32768, maxEdges: 250, theme: 'base',
  themeVariables: {darkMode: input.dark, background: color.surface, primaryColor: color.accentSoft,
    primaryTextColor: color.ink, primaryBorderColor: color.accent, secondaryColor: color.panel,
    tertiaryColor: color.surface, lineColor: color.secondary, textColor: color.ink,
    mainBkg: color.accentSoft, nodeBorder: color.accent, clusterBkg: color.panel, clusterBorder: color.border,
    edgeLabelBackground: color.surface, actorBkg: color.panel, actorTextColor: color.ink,
    signalColor: color.secondary, signalTextColor: color.ink, noteBkgColor: color.panel, noteTextColor: color.ink},
  fontFamily: 'system-ui, sans-serif', htmlLabels: false,
  secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'maxTextSize', 'maxEdges',
    'theme', 'themeCSS', 'themeVariables', 'fontFamily', 'htmlLabels', 'flowchart'],
  flowchart: {htmlLabels: false, useMaxWidth: true}})
try {
  const {svg} = await mermaid.render('mermaid-diagram', input.source)
  output.innerHTML = svg
  // Prose diagrams never navigate or bind model-authored callbacks.
  for (const link of output.querySelectorAll('a')) {link.removeAttribute('href'); link.removeAttribute('xlink:href')}
  output.addEventListener('click', event => event.preventDefault())
  const graph = output.querySelector('svg')
  if (!graph) throw Error('No diagram')
  const bounds = graph.viewBox.baseVal
  const width = bounds.width || 640, height = bounds.height || 320
  let zoom = 1
  const widthFit = () => Math.min(1, Math.max(0.01, (document.documentElement.clientWidth - 24) / width))
  const fit = () => Math.min(widthFit(), Math.max(0.01, (window.innerHeight - 72) / height))
  const resize = () => {
    const scale = fit() * zoom
    graph.style.maxWidth = 'none'; graph.style.width = `${width * scale}px`; graph.style.height = `${height * scale}px`
    document.getElementById('zoom').textContent = `${Math.round(scale * 100)}%`
    send({status: 'ready', height: Math.min(560, Math.max(160, height * widthFit() + 72))})
  }
  document.getElementById('out').onclick = () => {zoom = Math.max(0.5, zoom / 1.25); resize()}
  document.getElementById('in').onclick = () => {zoom = Math.min(8, zoom * 1.25); resize()}
  document.getElementById('fit').onclick = () => {zoom = 1; resize(); output.scrollTo(0, 0)}
  window.addEventListener('resize', resize)
  status.hidden = true
  document.getElementById('controls').hidden = false
  resize()
} catch {
  output.replaceChildren()
  status.textContent = 'This diagram could not be rendered. Open Source to read or copy it.'
  send({status: 'error', height: 160})
}
})()
