const { contextBridge, ipcRenderer } = require('electron')

// An element of the page named so that it is found again: by its nearest
// identified ancestor, then step by step by tag and place among its siblings.
function selectorOf(element) {
  const steps = []
  for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
    if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) {steps.unshift('#' + CSS.escape(node.id)); break}
    const tag = node.localName, same = [...node.parentElement?.children ?? [node]].filter(child => child.localName === tag)
    steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag)
  }
  return (steps.join(' > ') || 'html').slice(0, 1024)
}
const page = () => ({url: location.href, title: document.title.slice(0, 200)})

// Selected text by the element holding it, its own text and the text just
// before and after it there, which tell it apart from the same words elsewhere.
function quoted(selection) {
  const range = selection.rangeCount ? selection.getRangeAt(0) : undefined
  if (!range) return {}
  // The element the text is in: a selection that runs on only into the space
  // before the next block, as a triple click makes, is still its own block's.
  const selected = range.toString(), span = document.createRange()
  let element = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement
  while (element && !element.contains(range.endContainer)) {
    span.setStart(range.startContainer, range.startOffset); span.setEnd(element, element.childNodes.length)
    const within = span.toString()
    if (selected.startsWith(within) && !selected.slice(within.length).trim()) break
    element = element.parentElement
  }
  if (!element) return {}
  span.setStart(element, 0); span.setEnd(range.startContainer, range.startOffset)
  const text = element.textContent ?? '', start = span.toString().length, exact = text.slice(start, start + selected.length)
  // As much text around the quote as its annotation keeps (quoteContext, machine/ports/annotation.ts).
  return {element: selectorOf(element), quote: {before: text.slice(Math.max(0, start - 32), start), exact, after: text.slice(start + exact.length, start + exact.length + 32)}}
}

// The browser refuses a drag from a page of another origin into the page that
// embeds it (https://crbug.com/59081), so text selected in a site Berry shows,
// or an image on it, could not be dragged into a conversation. In those pages
// this script, apart from the page's own scripts, hands such a drag to the
// window instead: the native drag gives way to the pointer that makes it. The
// page's own draggable elements keep their native drags.
function relayDrags() {
  addEventListener('dragstart', event => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement
    if (!event.isTrusted || event.defaultPrevented || !target || target.closest('[draggable="true"]')) return
    const image = target instanceof HTMLImageElement ? target.currentSrc || target.src : ''
    const selection = getSelection(), text = image ? '' : String(selection ?? '')
    if (image ? !/^(https?:|data:image\/)/.test(image) || image.length > 20971520 : !text.trim() || text.length > 102400) return
    event.preventDefault()
    const root = document.documentElement, cursor = root.style.cursor
    const send = (phase, pointer) => ipcRenderer.send('view:drag', {phase, x: pointer.screenX, y: pointer.screenY,
      ...(phase === 'start' ? image ? {image} : {text, page: page(), ...quoted(selection)} : {})})
    const move = pointer => send('move', pointer)
    const select = selection => selection.preventDefault()
    const finish = (phase, pointer) => {
      removeEventListener('mousemove', move, true); removeEventListener('mouseup', release, true)
      removeEventListener('selectstart', select, true); removeEventListener('keydown', key, true); removeEventListener('blur', leave)
      root.style.cursor = cursor
      send(phase, pointer)
    }
    const release = pointer => finish('end', pointer)
    const key = press => {if (press.key === 'Escape') finish('cancel', {screenX: 0, screenY: 0})}
    const leave = () => finish('cancel', {screenX: 0, screenY: 0})
    // While the button is held, the pointer stays this page's, outside it too.
    addEventListener('mousemove', move, true); addEventListener('mouseup', release, true)
    addEventListener('selectstart', select, true); addEventListener('keydown', key, true); addEventListener('blur', leave)
    root.style.cursor = 'copy'
    send('start', event)
  })
}

// The window asks what this page shows at a point of its viewport, such as
// under an area a person comments on.
function answerInspections() {
  ipcRenderer.on('view:inspect', (_event, request) => {
    const element = document.elementFromPoint(request.x, request.y)
    ipcRenderer.send('view:inspected', {id: request.id, ...page(), scrollX, scrollY, ...(element ? {element: selectorOf(element)} : {})})
  })
}

if (!process.isMainFrame) {relayDrags(); answerInspections()}
else {
// One native subscription per document; individual frames own disposable
// callbacks. Retaining several cards must not multiply IPC event listeners.
const frameFailures = new Set()
ipcRenderer.on('view:frame-failure', (_event, failure) => {
  for (const listener of [...frameFailures]) listener(failure)
})
const connect = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error) throw new Error(result.error)
  return result.connection
}
const picture = async (channel, ...args) => {
  const result = await ipcRenderer.invoke(channel, ...args)
  if (result.error) throw new Error(result.error)
  return result.value
}

contextBridge.exposeInMainWorld('berry', Object.freeze({
  loggingLevel: process.argv.find(value => value.startsWith('--berry-log-level='))?.slice('--berry-log-level='.length) ?? 'info',
  diagnostic: line => typeof line === 'string' && line.length <= 8192 ? ipcRenderer.invoke('app:diagnostic', line) : Promise.resolve(false),
  chrome: Object.freeze({platform: process.platform, colors: value => ipcRenderer.invoke('view:colors', value)}),
  view: JSON.parse(Buffer.from(process.argv.find(value => value.startsWith('--berry-view='))?.slice('--berry-view='.length) ?? '', 'base64').toString('utf8')),
  savedConnection: () => ipcRenderer.invoke('view:connection'),
  saveConnection: (connection, identity) => ipcRenderer.invoke('view:save', connection, identity),
  open: target => ipcRenderer.invoke('view:open', target),
  openExternal: url => ipcRenderer.invoke('view:external', url),
  showFiles: () => ipcRenderer.invoke('view:files'),
  capture: area => picture('view:capture', area),
  image: address => picture('view:image', address),
  inspect: (frame, point) => picture('view:inspect', frame, point),
  shortcut: target => ipcRenderer.invoke('view:shortcut', target),
  close: () => ipcRenderer.invoke('view:close'),
  notify: notice => ipcRenderer.invoke('notifications:show', notice),
  ...(['win32', 'darwin'].includes(process.platform) ? {startAtLogin: enabled => ipcRenderer.invoke('app:start-at-login', enabled)} : {}),
  onDestination: listener => {
    const receive = (_event, target) => listener(target)
    ipcRenderer.on('view:destination', receive)
    return () => ipcRenderer.removeListener('view:destination', receive)
  },
  onFrameFailure: listener => {
    frameFailures.add(listener)
    return () => frameFailures.delete(listener)
  },
  connection: () => connect('machine:connect'),
  reopen: machineId => connect('machine:reopen', machineId),
  onStartup: listener => {
    const changed = (_event, state) => listener(state)
    ipcRenderer.on('machine:status', changed)
    ipcRenderer.send('machine:observe')
    return () => ipcRenderer.removeListener('machine:status', changed)
  },
  onResume: listener => {
    const resume = () => listener()
    ipcRenderer.on('app:resume', resume)
    return () => ipcRenderer.removeListener('app:resume', resume)
  },
  browser: Object.freeze({ present: bounds => ipcRenderer.invoke('browser:present', bounds), still: () => picture('browser:still') }),
  // Drags a page of this window relays, in this window's coordinates.
  onDrag: listener => {
    const receive = (_event, drag) => listener(drag)
    ipcRenderer.on('view:drag', receive)
    return () => ipcRenderer.removeListener('view:drag', receive)
  },
}))
}
