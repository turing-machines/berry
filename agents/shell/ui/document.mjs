import {h} from './ink.mjs'
import {Spinner} from './theme.mjs'
import {highlightCodeRows} from './highlight.mjs'
import {detectLanguage} from './syntax.mjs'
import {copySelection, Line, pageContentRows, PaneBody, renderRows, selectMouse, selectedText} from './view.mjs'
import {spanRow} from './spans.mjs'
import {messageRows, textRows} from './messages.mjs'

function statusVariant(value) {
  const v = String(value || '').toLowerCase()
  if (v === 'completed' || v === 'active') return 'success'
  if (v === 'failed' || v === 'error') return 'error'
  if (v === 'cancelled' || v === 'deferred') return 'warning'
  return 'info'
}

export function inspectorRows(sdk, fields, messages, width, callTree = []) {
  const rows = []
  const labels = Math.max(...fields.map(([label]) => sdk.displayWidth(label)))
  for (const [label, value] of fields) {
    const status = label === 'Status'
    const lines = sdk.wrapPlain(status ? '[' + value + ']' : value, Math.max(1, width - labels - 2))
    for (const [i, text] of lines.entries()) {
      const prefix = i === 0 ? label : ''
      rows.push(spanRow([{text: prefix + ' '.repeat(labels + 2 - sdk.displayWidth(prefix)), style: {dimColor: true}},
        {text, style: status ? {tone: statusVariant(value)} : undefined}]))
    }
  }
  const blank = {plain: '', styled: h(Line, null)}
  function section(label) {
    const room = Math.max(0, width - sdk.displayWidth(label) - 2)
    const left = Math.floor(room / 2)
    rows.push(blank, spanRow([{text: '─'.repeat(left) + ' ' + label + ' ' + '─'.repeat(room - left), style: {dimColor: true}}]))
  }
  if (callTree.length) {
    section('Call Tree')
    for (const node of callTree) {
      const icon = node.status === 'completed' ? '✓' : node.status === 'failed' ? '✗' : node.status === 'cancelled' ? '■' : '⋯'
      const tone = node.status === 'completed' ? 'success' : node.status === 'failed' ? 'error'
        : node.status === 'cancelled' ? 'warning' : 'info'
      const dur = node.duration ? ' · ' + node.duration : ''
      rows.push(spanRow([{text: node.prefix, style: {dimColor: true}}, {text: icon + ' ', style: {tone}},
        {text: sdk.sanitizeLine(node.label)}, {text: dur, style: {dimColor: true}}]))
    }
  }
  if (messages.length) section('Messages')
  for (const msg of messages) rows.push(...messageRows(sdk, msg, width), blank)
  return rows
}

// Scrollable Markdown, syntax-highlighted code, or plain-text document pane.
export function documentSurface(sdk, title, load, route) {
  return {
    route,
    title,
    async mount(viewport, control, signal) {
      viewport.draw(h(Spinner, {label: 'Opening ' + sdk.sanitizeLine(title) + '…'}))
      const loaded = await load(signal)
      const docTitle = loaded.title || title
      control.setTitle(docTitle)
      let cachedWidth = 0, lines = [], hrefs = []
      const transcript = new sdk.ScrollableTranscript((row, col) => loaded.follow &&
        lines[row]?.links?.find(link => link.start <= col && col < link.end)?.href)
      const follow = href => {
        try {loaded.follow(href, control, viewport)}
        catch (error) {control.notice(error.message)}
      }
      viewport.remember(() => ({top: transcript.top}))
      const bodyHeight = () => pageContentRows(viewport)
      const maxTop = () => Math.max(0, lines.length - bodyHeight())
      const render = (top = transcript.top, anchor) => {
        const w = Math.max(1, viewport.columns - 1)
        if (w !== cachedWidth) {
          transcript.clearSelection()
          cachedWidth = w
          if (loaded.rows) {
            lines = loaded.rows(w)
          } else if (loaded.markdown) {
            lines = textRows(sdk, loaded.text || '', w, true)
            if (loaded.follow) hrefs = [...new Set(lines.flatMap(row => row.links?.map(link => link.href) ?? []))]
          } else {
            const lang = loaded.language || detectLanguage(docTitle)
            lines = lang
              ? highlightCodeRows(sdk, loaded.text || '', lang, w)
              : textRows(sdk, loaded.text || '', w, false)
          }
        }
        const height = bodyHeight()
        if (anchor) {
          const index = lines.findIndex(row => row.anchor === anchor)
          if (index < 0) control.notice('Heading not found in preview: #' + anchor)
          else top = index
        }
        const visible = transcript.slice(lines, height, selectedText, top)
        const start = transcript.top
        const pos = lines.length > height ? ` (${start + 1}-${Math.min(lines.length, start + height)}/${lines.length})` : ''
        viewport.draw(h(PaneBody, {
          scrollbar: {contentHeight: lines.length, viewportHeight: height, scrollOffset: start},
        }, ...renderRows(visible)), undefined, h(Line, {dimColor: true}, '↑↓/PgUp/PgDn scroll' + pos + (hrefs.length ? ' · Enter links' : '') + ' · Ctrl+C copy · Esc back'))
      }
      const stop = new AbortController()
      const unresize = viewport.onResize(render)
      const unlisten = viewport.listen(event => {
        if (event.type === 'eof') {stop.abort(); return}
        if (event.type === 'mouse') {
          if (event.col <= cachedWidth || event.action !== 'down') {
            const href = selectMouse(transcript, viewport, event)
            if (href && loaded.follow) {follow(href); return}
          }
          render()
          return
        }
        if (event.type === 'key' && event.key === 'enter' && hrefs.length) {loaded.choose(hrefs, follow, control); return}
        if (event.type === 'key' && event.key === 'ctrl+c' && copySelection(transcript, viewport, control)) {render(); return}
        const next = sdk.documentScrollTop(event, transcript.top, bodyHeight(), maxTop())
        if (next !== transcript.top) render(next)
      })
      try {
        render(viewport.saved?.top ?? 0, viewport.saved?.top === undefined ? loaded.anchor : undefined)
        await new Promise(resolve => {
          const done = AbortSignal.any([signal, stop.signal])
          if (done.aborted) {resolve(); return}
          done.addEventListener('abort', () => resolve(), {once: true})
        })
      } finally {unresize(); unlisten()}
    },
  }
}
