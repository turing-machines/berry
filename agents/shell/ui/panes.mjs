import {randomUUID} from 'node:crypto'
import {posix} from 'node:path'
import {createChatController, readSessionTranscript, sessionGone} from './chat.mjs'
import {formatBytes} from './berry-ui.mjs'
import {Badge, Box, h} from './ink.mjs'
import {menuLabelWidth, menuWindow, tableLayout} from './menu.mjs'
import {Spinner} from './theme.mjs'
import {formatDuration, shortId, treePrefix} from './messages.mjs'
import {copySelection, drawFieldPage, fieldRow, Line, MenuOverlay, PaneBody, PtyFrame, renderRows, selectMouse, selectedText} from './view.mjs'
import {documentSurface, inspectorRows} from './document.mjs'

function formatAge(ms, now) {
  if (typeof ms !== 'number') return '—'
  const sec = Math.max(0, Math.floor((now - ms) / 1000))
  if (sec < 60) return 'now'
  if (sec < 3600) return Math.floor(sec / 60) + 'm'
  if (sec < 86400) return Math.floor(sec / 3600) + 'h'
  return Math.floor(sec / 86400) + 'd'
}

function statusLabel(status) {
  if (status === 'waiting-for-input') return 'WFI'
  return String(status || '—')
}

function selectedItems(items, selected, marks) {
  if (!marks?.size) return selected ? [selected] : []
  const byId = new Map(items.map(item => [item.id, item]))
  return [...marks].map(id => byId.get(id)).filter(Boolean)
}

async function confirmDelete(control, del, picked, signal, marks) {
  const targets = picked.filter(row => row.markable)
  if (!targets.length) {
    if (del.blockedMessage) control.notice(del.blockedMessage)
    return false
  }
  const ok = await control.confirm({
    title: del.title || 'Delete',
    question: del.question(targets),
    confirmLabel: typeof del.confirmLabel === 'function' ? del.confirmLabel(targets) : (del.confirmLabel || 'Delete'),
    cancelLabel: 'Cancel',
  })
  if (!ok || signal.aborted) return false
  await del.remove(targets, signal, marks)
  return true
}

async function mountListPane(sdk, viewport, control, lifetime, rootPage, subscribe, initialFrames = []) {
  const {MenuSelection, sanitizeLine} = sdk
  let saved = viewport.saved?.pages ?? []
  const frameFor = (page, via, overlay = false, label) => ({page, via, overlay, label, focus: undefined, query: '', first: undefined})
  const stack = [frameFor(rootPage), ...initialFrames.map(frame => frameFor(frame.page, 'page', false, frame.label))]
  const waiters = []
  let current = null
  const selection = new sdk.ScrollableTranscript()
  let layoutTable
  let menu = null
  let window
  let lastSelected = '\0'
  let refreshTimer = null
  let pendingDraw = false, loading
  const invalidate = () => {for (const frame of stack) frame.data = null}

  viewport.remember(() => ({pages: saved.length ? saved : stack.map(frame => ({via: frame.via, query: frame.query,
    focus: frame.focus, first: frame.first, marks: frame.marks && [...frame.marks]}))}))

  // Only page factories can reopen navigation. Row actions can start sessions,
  // change configuration or delete data and must only run on new input.
  function childPage(frame, item, via) {
    const page = via === 'options' ? item?.options : via === 'page' ? item?.page : current.overlays?.[via]?.(item)
    if (!page) return false
    frame.focus = item.id
    stack.push(frameFor(page, via, via !== 'page' || Boolean(item.select), item.label))
    return true
  }

  const pushEvent = ev => {
    if (waiters.length) waiters.shift()(ev)
    else queue.push(ev)
  }
  const queue = []
  function nextEvent() {
    if (queue.length) return queue.shift()
    if (pendingDraw) draw()
    return new Promise(resolve => {
      if (lifetime.aborted) {resolve({type: 'eof'}); return}
      const onAbort = () => resolve({type: 'eof'})
      lifetime.addEventListener('abort', onAbort, {once: true})
      waiters.push(ev => {lifetime.removeEventListener('abort', onAbort); resolve(ev)})
    })
  }

  const selectMenu = (screen, query, id, first) => {
    const focus = screen.items.find(i => i.id === id)
    return new MenuSelection(screen.items, query, focus, screen.items.find(i => i.id === first))
  }

  function draw() {
    pendingDraw = false
    if (!current || !menu || lifetime.aborted) return
    const selId = menu.selected?.id
    if (selId !== lastSelected) {lastSelected = selId; current.onSelect?.(menu.selected)}
    window = menuWindow(sdk, viewport, menu, current, layoutTable, stack.length > 1 ? 'Enter select · Esc back' : '', selection)
    const frame = stack.at(-1)
    frame.focus = selId
    frame.query = menu.query
    frame.first = window.list[0]?.id
    viewport.draw(viewport.popup ? h(MenuOverlay, {menu: window}) : window.content, undefined, window.footer)
  }

  const unresize = viewport.onResize(() => {selection.clearSelection(); draw()})
  const unresume = viewport.onResume?.(() => pushEvent({type: 'refresh'})) ?? (() => {})
  const unsub = subscribe?.(() => pushEvent({type: 'refresh'})) ?? (() => {})
  const captureEscape = () => !viewport.popup && (stack.length > 1 || Boolean(menu?.query) || current?.backToCaller)
  const unlisten = viewport.listen(event => {
    if (loading && event.key === 'escape') {saved = []; queue.length = 0; loading.abort(); return}
    pushEvent(event)
  }, {captureEscape})

  try {
    while (!lifetime.aborted) {
      const frame = stack.at(-1)
      pendingDraw = false
      if (viewport.modal) control.setTitle([viewport.title, ...stack.slice(1).map(frame => frame.label)].join(' → '))
      try {
        if (viewport.modal && !frame.data) {
          loading = new AbortController()
          viewport.draw(h(Spinner, {label: 'Loading…'}))
          const page = await frame.page(AbortSignal.any([lifetime, loading.signal]), frame.data === null)
          loading.signal.throwIfAborted()
          frame.data = page
        }
        current = frame.data ?? await frame.page(lifetime)
      } catch (error) {
        if (lifetime.aborted) return
        if (loading?.signal.aborted) {
          if (stack.length === 1) {control.pop(); return}
          stack.pop()
          continue
        }
        current = {title: 'Unable to load panel', items: [], error: error.message, notice: 'Ctrl+R retry · Esc back'}
      } finally {loading = undefined}
      if (lifetime.aborted) break
      const restored = saved[stack.length - 1]
      if (restored) {
        frame.query = restored.query ?? ''
        frame.focus = restored.focus
        frame.first = restored.first
        for (const id of restored.marks ?? []) current.batch?.marked.add(id)
      }
      frame.marks = current.batch?.marked
      if (current.batch?.marked) {
        const live = new Set(current.items.filter(i => i.markable).map(i => i.id))
        for (const id of current.batch.marked) if (!live.has(id)) current.batch.marked.delete(id)
      }
      layoutTable = current.table && tableLayout(sdk, current.table, current.items)
      menu = selectMenu(current, frame.query, frame.focus, frame.first)
      if (restored) {
        const next = saved[stack.length]
        if (next && menu.selected?.id === frame.focus && childPage(frame, menu.selected, next.via)) continue
        saved = []
      }
      lastSelected = '\0'
      draw()

      if (refreshTimer) {clearTimeout(refreshTimer); refreshTimer = null}
      const scheduleRefresh = () => {
        if (!current?.pollMs || lifetime.aborted) return
        refreshTimer = setTimeout(() => {refreshTimer = null; pushEvent({type: 'refresh'})}, current.pollMs)
        refreshTimer.unref?.()
      }
      scheduleRefresh()

      for (;;) {
        const event = await nextEvent()
        if (lifetime.aborted || event.type === 'eof') return
        if (event.type === 'refresh') {
          invalidate()
          if (menu.selected) frame.focus = menu.selected.id
          frame.query = menu.query
          break
        }
        const key = event.type === 'key' ? event.key : undefined
        if (key === 'ctrl+c' && copySelection(selection, viewport, control)) {draw(); continue}
        if (key || event.type === 'text') selection.clearSelection()
        if (key === 'ctrl+r') {pushEvent({type: 'refresh'}); continue}
        if (key === 'left' || key === 'right') {
          if (pendingDraw) draw()
          if (window.moveAcross(key)) {pendingDraw = true; continue}
        }
        if (key === 'left' && stack.length > 1) {stack.pop(); break}
        const item = menu.selected
        const batch = current.batch
        if (batch && (key === 'insert' || event.type === 'text' && event.text === ' ' && !menu.query)) {
          if (item?.markable) {
            if (!batch.marked.delete(item.id)) batch.marked.add(item.id)
          }
          if (key === 'insert') menu.move('pagedown', 1)
          draw()
          continue
        }
        // Single SSOT delete flow for EVERY deletable list (Sessions, Packages,
        // Deployments, Secrets, Files): if Ins marks exist, act strictly on the
        // marked subset; otherwise act on the focused row. Always confirm first.
        if (current.delete && (key === 'f8' || key === 'delete')) {
          const marks = batch?.marked ?? new Set()
          const picked = selectedItems(current.items, item, marks)
          if (picked.length) {
            if (item) frame.focus = item.id
            frame.query = menu.query
            if (refreshTimer) {clearTimeout(refreshTimer); refreshTimer = null}
            if (await confirmDelete(control, current.delete, picked, lifetime, marks)) invalidate()
            break
          }
          continue
        }
        if (key && current.overlays?.[key] && childPage(frame, item, key)) break
        if (key && current.keys && Object.hasOwn(current.keys, key)) {
          const res = current.keys[key](item, batch?.marked ?? new Set())
          if (typeof res === 'function') {
            if (item) frame.focus = item.id
            frame.query = menu.query
            if (refreshTimer) {clearTimeout(refreshTimer); refreshTimer = null}
            await res(lifetime)
            invalidate()
            if (frame.overlay) stack.pop()
            break
          }
          draw()
          continue
        }
        if (key === 'escape') {
          // An earlier queued Escape may already have cleared the filter or left a page.
          if (!captureEscape()) {control.escape(); continue}
          if (menu.query) {menu.filter(''); draw(); continue}
          if (stack.length > 1) {stack.pop(); break}
          control.pop()
          continue
        }
        if (key === 'right' && childPage(frame, item, 'options')) break
        if (item && (key === 'enter' || key === 'newline')) {
          frame.focus = item.id
          frame.query = menu.query
          if (refreshTimer) {clearTimeout(refreshTimer); refreshTimer = null}
          if (childPage(frame, item, 'page')) break
          let next
          try {next = await item.action(lifetime)}
          catch (error) {if (!lifetime.aborted) control.notice(error.message)}
          if (next !== false) invalidate()
          if (next === 'pop' && stack.length > 1 || frame.overlay) {
            stack.pop()
          }
          break
        }
        if (event.type === 'mouse') {
          if (pendingDraw) draw()
          if (event.action === 'down' || event.action === 'drag' || event.action === 'up') {
            const point = window.pointAt(event.col, event.row)
            if (event.action === 'down') {
              if (!point.item) continue
              menu.focus(point.item)
            }
            selectMouse(selection, viewport, {action: event.action, col: point.col, row: point.row})
            draw()
          } else if (menu.scroll(event.action, window.capacity)) {
            selection.clearSelection()
            draw()
          }
          continue
        }
        if (key === 'backspace') menu.backspace()
        else if (event.type === 'text') menu.filter(menu.query + sanitizeLine(event.text))
        else {
          if (pendingDraw && (key === 'pageup' || key === 'pagedown')) draw()
          if (!menu.move(key ?? '', window.list.length)) continue
        }
        pendingDraw = true
      }
    }
  } finally {
    if (refreshTimer) clearTimeout(refreshTimer)
    unsub()
    unresume()
    unresize()
    unlisten()
  }
}

// Embedded PTY surface — hosts BOTH raw $SHELL terminals and sibling terminal
// agents (clodex, tui-chat) over Berry's unified api/resource terminal protocol.
// Supports primary-buffer scrollback (Shift+PgUp/PgDn + wheel), OSC 0/2 live
// titles, bracketed paste (?2004), agent-activity indicator, mouse selection
// + Ctrl+C copy when !mouseTracking, and non-destructive exit banners on errors.
export function ptySurface(sdk, title, openUrl, {sessionId, closeUrl, address} = {}) {
  const {ScrollableTranscript, TerminalResource} = sdk
  // Only a view that owns the process may replace it on restart.
  const restartable = Boolean(closeUrl)
  return {
    get route() {return address?.()},
    title,
    ...(sessionId && {sessionId}),
    native: true,
    async mount(viewport, control, signal) {
      let restarting = false
      for (;;) {
        viewport.draw(h(Spinner, {label: 'Connecting ' + sdk.sanitizeLine(title) + '…'}))
        const url = openUrl(viewport.columns, viewport.rows, signal, restarting)
        const resource = new TerminalResource(url)
        resource.setFocused(Boolean(viewport.focused))
        const transcript = new ScrollableTranscript()
        let scroll = restarting ? 0 : viewport.saved?.offset ?? 0
        viewport.remember(() => ({offset: scroll || transcript.offset}))
        const done = Promise.withResolvers()
        let lastFrame = null
        let allRows = []
        let exitNotice = null
        let restart = false

        const updateTitle = () => {
          let label = title
          if (lastFrame?.title && lastFrame.title !== title) label += ' · ' + sdk.sanitizeLine(lastFrame.title)
          if (exitNotice) label += ' [exited]'
          else if (lastFrame?.inputBy === 'agent' && !lastFrame.controlHeld) label += ' [Agent]'
          if (transcript.offset > 0) label += ' [-' + transcript.offset + ']'
          control.setTitle(label)
        }

        const buildRows = frame => {
          const combined = frame.alternate ? frame.rows : [...frame.scrollback, ...frame.rows]
          return combined.map((rawRow, idx) => {
            const liveIdx = idx - (frame.alternate ? 0 : frame.scrollback.length)
            const plain = liveIdx >= 0 && liveIdx < frame.plainRows.length ? frame.plainRows[liveIdx] : sdk.stripAnsi(rawRow)
            return {plain, styled: h(PtyFrame, {sdk, rows: [rawRow], width: viewport.columns})}
          })
        }

        const draw = () => {
          if (!lastFrame || signal.aborted) return
          updateTitle()
          const bodyRows = Math.max(1, viewport.rows - (exitNotice ? 1 : 0))
          const visible = transcript.slice(allRows, bodyRows, selectedText)
          if (scroll) {
            transcript.scrollBy(scroll)
            scroll = 0
            draw()
            return
          }
          if (!exitNotice && transcript.offset === 0 && !transcript.hasSelection) {
            viewport.draw(h(PtyFrame, {sdk, rows: lastFrame.rows, width: viewport.columns}), lastFrame.cursor)
            return
          }
          const rendered = renderRows(visible)
          const footer = exitNotice
            ? h(Box, {height: 1, columnGap: 1},
                h(Badge, {variant: 'error'}, 'exit'),
                h(Line, {tone: 'error'},
                  sdk.sanitizeLine(exitNotice) + (restartable ? ' · R restart · Esc close' : ' · Esc close')))
            : undefined
          const scrollOffset = Math.max(0, allRows.length - bodyRows - transcript.offset)
          viewport.draw(h(PaneBody, {
            footer,
            scrollbar: !lastFrame.alternate && allRows.length > bodyRows
              ? {contentHeight: allRows.length, viewportHeight: bodyRows, scrollOffset}
              : undefined,
          }, ...rendered))
        }

        const unlisten = viewport.listen((event, raw) => {
          if (event.type === 'key' && event.key === 'ctrl+c' && copySelection(transcript, viewport, control)) {
            draw()
            return
          }
          if (event.type === 'mouse' && (exitNotice || lastFrame && !lastFrame.mouseTracking)) {
            selectMouse(transcript, viewport, event)
            draw()
            return
          }
          if (exitNotice) {
            if (event.type === 'eof') {done.resolve(); return}
            if (event.type === 'text' && restartable && (event.text === 'r' || event.text === 'R')) {
              restart = true
              done.resolve()
              return
            }
            if (event.type === 'key') {
              if (event.key === 'escape') {done.resolve(); return}
              if (event.key === 'pageup' || event.key === 'shift+pageup') {transcript.scrollBy(transcript.bodyRows); draw(); return}
              if (event.key === 'pagedown' || event.key === 'shift+pagedown') {transcript.scrollBy(-transcript.bodyRows); draw(); return}
              if (event.key === 'up') {transcript.scrollBy(1); draw(); return}
              if (event.key === 'down') {transcript.scrollBy(-1); draw(); return}
            }
            return
          }
          if (event.type === 'key' && !lastFrame?.alternate) {
            if (event.key === 'shift+pageup') {
              if (lastFrame?.scrollback.length) {transcript.scrollBy(Math.max(1, viewport.rows - 1)); draw()}
              return
            }
            if (event.key === 'shift+pagedown') {
              if (transcript.offset > 0) {transcript.scrollBy(-Math.max(1, viewport.rows - 1)); draw()}
              return
            }
          }
          if (event.type !== 'mouse' && event.type !== 'focus' && (transcript.offset > 0 || transcript.hasSelection)) {
            transcript.scrollToBottom()
            transcript.clearSelection()
            draw()
          }
          resource.sendInput(event, raw)
        }, {native: true})
        const unresize = viewport.onResize(() => {
          if (!exitNotice) resource.resize(viewport.columns, viewport.rows)
          if (lastFrame) {allRows = buildRows(lastFrame); draw()}
        })
        const unfocus = viewport.onFocus?.(focused => resource.setFocused(focused)) ?? (() => {})
        const onAbort = () => done.resolve()
        signal.addEventListener('abort', onAbort, {once: true})
        resource.start(viewport.columns, viewport.rows, frame => {
          if (!lastFrame) viewport.changed()
          if (frame.clipboard) viewport.copy(frame.clipboard)
          lastFrame = frame
          allRows = buildRows(frame)
          draw()
        }, (_reason, error) => {
          if (error && lastFrame && !signal.aborted) {
            exitNotice = error.message
            draw()
          } else if (error && restartable && !signal.aborted) {
            exitNotice = error.message
            lastFrame = {rows: [], scrollback: [], plainRows: []}
            draw()
          } else if (error) {
            done.reject(error)
          } else {
            done.resolve()
          }
        }, signal)
        try {
          await done.promise
        } finally {
          signal.removeEventListener('abort', onAbort)
          unfocus()
          unresize()
          unlisten()
          await resource.close()
          if (closeUrl && !viewport.closing) await url.then(closeUrl, () => {})
        }
        if (!restart || signal.aborted) return
        restarting = true
      }
    },
  }
}

function shortCallLabel(binding, name) {
  if (name) return name
  if (typeof binding !== 'string') return 'call'
  if (binding.startsWith('package/')) return 'routine ' + shortId(binding.split('/').at(-1))
  return binding
}

// Reconstruct a bounded parent->child execution call tree directly from History.
async function readCallTree(api, sessionId, signal) {
  const nodes = new Map()
  const proposed = new Map()
  let cursor
  for (let p = 0; p < 5; p++) {
    const page = await api.history.readEntries(sessionId, {limit: 100, ...(cursor ? {cursor} : {})}, signal)
    for (const e of page.entries) {
      if (e.type === 'model.proposal' && typeof e.parent === 'string' && Array.isArray(e.proposals)) {
        const q = proposed.get(e.parent) ?? []
        for (const pr of e.proposals) if (pr && typeof pr.binding === 'string') q.push(pr.binding)
        if (q.length) proposed.set(e.parent, q)
      } else if (e.type === 'call.input' || e.type === 'tool.call') {
        const b = typeof e.binding === 'string' ? e.binding : ''
        if (b === 'io_read' || b === 'io_write') continue
        const parent = typeof e.parent === 'string' ? e.parent : null
        const queued = e.type === 'tool.call' && parent ? proposed.get(parent)?.shift() : undefined
        nodes.set(e.call, {
          call: e.call,
          parent,
          label: shortCallLabel(b, queued && queued !== b ? queued : undefined),
          startedAt: typeof e.startedAt === 'number' ? e.startedAt : undefined,
          endedAt: undefined,
          status: 'running',
        })
      } else if (e.type === 'call.outcome' || e.type === 'tool.result') {
        const node = nodes.get(e.call)
        if (!node) continue
        if (typeof e.endedAt === 'number') node.endedAt = e.endedAt
        if (e.outcome && typeof e.outcome.status === 'string') node.status = e.outcome.status
      }
    }
    if (!page.next) break
    cursor = page.next
  }
  const children = new Map()
  const roots = []
  for (const node of nodes.values()) {
    if (node.parent && nodes.has(node.parent)) {
      const list = children.get(node.parent) ?? []
      list.push(node)
      children.set(node.parent, list)
    } else {
      roots.push(node)
    }
  }
  const rows = []
  const walk = (list, depth) => {
    const prefix = treePrefix(depth)
    for (const node of list) {
      const duration = typeof node.startedAt === 'number' && typeof node.endedAt === 'number' && node.endedAt >= node.startedAt
        ? formatDuration(node.endedAt - node.startedAt) : ''
      rows.push({prefix, status: node.status, label: node.label, duration})
      const kids = children.get(node.call)
      if (kids?.length) walk(kids, depth + 1)
    }
  }
  walk(roots, 0)
  return rows.slice(0, 120)
}

export function sessionInspectorSurface(sdk, env, sessionId) {
  return documentSurface(sdk, 'Session ' + shortId(sessionId), async signal => {
    const summary = await env.api.readSession(sessionId, signal)
    const active = Boolean(summary && sdk.activeSessionStatuses.includes(summary.status))
    const [messages, callTree] = await Promise.all([
      readSessionTranscript(sdk, env.api, sessionId, active, signal).catch(() => []),
      readCallTree(env.api, sessionId, signal).catch(() => []),
    ])
    const fields = [['Session', summary ? shortId(sessionId) + ' (' + summary.id + ')' : shortId(sessionId)]]
    if (summary) {
      if (summary.title) fields.push(['Title', summary.title])
      if (summary.agent) fields.push(['Agent', summary.agent])
      fields.push(['Status', statusLabel(summary.status)], ['Persist', summary.persist ? 'Yes' : 'No'],
        ['Created', new Date(summary.createdAt).toISOString()])
      if (summary.updatedAt) fields.push(['Updated', new Date(summary.updatedAt).toISOString()])
    }
    return {title: 'Inspect ' + shortId(sessionId), rows: width => inspectorRows(sdk, fields, messages, width, callTree)}
  }, ['inspect', sessionId])
}

export function createSurfaceFactory(sdk, env) {
  const openTerminal = (id, owner = id ? undefined : 'workbench') => ptySurface(
    sdk, 'Terminal', async (cols, rows, signal, restart) => {
      if (id && !restart) {
        const url = await env.host.terminalUrl(id, signal)
        if (!url) throw new Error('Terminal is no longer available: ' + id)
        return url
      }
      const opened = await env.host.openShell(cols, rows, undefined, signal)
      id = opened.id
      return opened.url
    }, {address: () => id && ['terminal', id, owner],
      closeUrl: owner === 'workbench' ? () => env.host.closeShell(id) : undefined},
  )

  // Runtime default preview for onboarding and unconfigured drafts.
  // Application-level coding-agent preferences (model, effort) live in shell.sqlite
  // and overlay draft previews + new berry.shell admissions without mutating runtime defaults.
  let generation, generationRead
  function normalizeDefaults(raw) {
    if (!raw || typeof raw !== 'object') return undefined
    const model = raw.model && typeof raw.model.provider === 'string' && raw.model.provider && typeof raw.model.model === 'string' && raw.model.model
      ? {provider: raw.model.provider, model: raw.model.model} : undefined
    const effort = typeof raw.effort === 'string' && raw.effort ? raw.effort : undefined
    return model || effort ? {...(model && {model}), ...(effort && {effort})} : undefined
  }
  let localDefaults = normalizeDefaults(env.readDefaults?.())
  function readShellDefaults() {return localDefaults}
  function updateShellDefaults(next) {
    localDefaults = normalizeDefaults(next)
    env.writeDefaults?.(localDefaults)
  }
  function withShellDefaults(preview) {
    if (!preview) return preview
    if (!localDefaults) return preview
    const model = localDefaults.model ?? preview.model
    const config = localDefaults.effort ? {...preview.config, effort: localDefaults.effort} : preview.config
    return {configured: preview.configured, model, ...(config && {config})}
  }
  function shellStartModels() {
    if (!localDefaults) return undefined
    const slot = {
      ...(localDefaults.model && {provider: localDefaults.model.provider, model: localDefaults.model.model}),
      ...(localDefaults.effort && {config: {effort: localDefaults.effort}}),
    }
    return Object.keys(slot).length ? {default: slot} : undefined
  }
  function observeGeneration({models, providers}) {
    const selected = models.find(m => m.kind === 'generation' && m.selected && !m.unavailable) ?? null
    generation = {
      configured: providers.some(row => row.connected),
      model: selected ? {provider: selected.provider, model: selected.model} : null,
      ...(selected?.config && {config: selected.config}),
    }
    return generation.model
  }
  function readGenerationModel() {
    const previous = generation
    return generationRead ??= env.session.previewGenerationModel(env.session.signal)
      .then(view => previous === generation ? generation = view : generation)
      .finally(() => {generationRead = undefined})
  }
  function handleShellConfigured(cfg, detail) {
    if (!detail) return
    const {slot, change, singleSlot} = detail
    if (slot && slot !== 'default' && !singleSlot) return
    const next = {...readShellDefaults()}
    if (change?.model !== undefined) {
      if (change.model === null) delete next.model
      else if (cfg?.model) next.model = {provider: cfg.model.provider, model: cfg.model.model}
      if (cfg?.config?.effort) next.effort = cfg.config.effort
      else delete next.effort
    }
    if (change?.config && Object.hasOwn(change.config, 'effort')) {
      if (change.config.effort === null) delete next.effort
      else if (typeof change.config.effort === 'string') next.effort = change.config.effort
    }
    updateShellDefaults(next)
  }

  const openSession = (sessionId, title, status, agent, start, lazy = false) => {
    const active = !status || sdk.activeSessionStatuses.includes(status)
    const shell = agent === 'berry.shell'
    const chat = createChatController(sdk, {
      sessionId, api: env.api, agent, start, lazy,
      ...(shell && !sessionId && {
        draftView: withShellDefaults(generation),
        readDraftView: () => readGenerationModel().then(withShellDefaults),
      }),
      ...(shell && {onConfigured: handleShellConfigured}),
      title: title && title !== shortId(sessionId) && title !== agent ? title : '',
      onOpenOther: env.onOpenOther,
      onSessionsChanged: env.notifySessionsChanged,
      onSessionDeleted: env.onSessionDeleted,
    })
    const chatSurface = chat.surface(factory)
    if (!active || shell) return chatSurface
    return {
      route: chatSurface.route,
      get title() {return chatSurface.title},
      applyTitle: chatSurface.applyTitle,
      sessionId,
      send: chat.send,
      async mount(viewport, control, signal) {
        const ptyUrl = await env.host.openSession(sessionId, viewport.columns, viewport.rows, signal)
        if (ptyUrl) {
          control.setTitle(title || shortId(sessionId))
          await ptySurface(sdk, title || shortId(sessionId), async () => ptyUrl, {sessionId}).mount(viewport, control, signal)
          return
        }
        await chatSurface.mount(viewport, control, signal)
      },
    }
  }

  async function* startShellSession(lifetime) {
    const models = shellStartModels()
    if (!models) {
      yield* env.api.startSession({binding: 'berry.shell', input: null, persist: true}, lifetime, {stream: true, ports: 'both'})
      return
    }
    const stream = env.api.startSession({binding: 'berry.shell', input: null, persist: true, models}, lifetime, {stream: true, ports: 'both'})
    const iterator = stream[Symbol.asyncIterator]()
    let first
    try {
      first = await iterator.next()
    } catch (error) {
      if (lifetime.aborted) throw error
      updateShellDefaults(undefined)
      yield* env.api.startSession({binding: 'berry.shell', input: null, persist: true}, lifetime, {stream: true, ports: 'both'})
      return
    }
    if (!first.done) yield first.value
    for (;;) {
      const step = await iterator.next()
      if (step.done) return
      yield step.value
    }
  }

  const newShellChat = (lazy = true) => openSession(undefined, '', 'running', 'berry.shell', startShellSession, lazy)

  async function launch(binding, signal) {
    if (binding === 'berry.shell') return newShellChat(false)
    const started = await env.api.startSession({binding, input: null, persist: true}, signal)
    env.notifySessionsChanged()
    return openSession(started.sessionId, binding, 'running', binding)
  }

  const packageInspectorSurface = name => documentSurface(sdk, name, async stop => {
    const current = await env.session.readPackage(name, stop)
    const deps = Object.entries(current.dependencies ?? {}).map(([dep, spec]) =>
      spec.startsWith('sha256:') ? `${dep} (${shortId(spec)})` : `${dep} (${spec})`)
    const fields = [
      ['Package', current.name],
      ['Digest', current.activeDigest || '—'],
      ['Main', current.main || '(library)'],
      ['Entries', Object.keys(current.entries ?? {}).join(', ') || '(none)'],
      ...(deps.length ? [['Dependencies', deps.join(', ')]] : []),
      ...(current.runner ? [['Runner', current.runner]] : []),
      ...(current.ui ? [['UI', current.ui]] : []),
      ...(current.description ? [['Description', current.description]] : []),
    ]
    return {title: 'Package · ' + current.name, rows: width => inspectorRows(sdk, fields, [], width)}
  }, ['package', name])

  const packagesSurface = () => ({
    route: ['packages'],
    title: 'Packages',
    async mount(viewport, control, signal) {
      let notice
      const marked = new Set()
      const launchPackage = (pkg, target) => async stop => {
        notice = undefined
        const binding = pkg.main ? pkg.name : undefined
        if (!binding) {notice = pkg.name + ' has no runnable entrypoint.'; return}
        try {
          const surface = await launch(binding, stop)
          if (surface.sessionId) control.notice('Started ' + pkg.name + ' (' + shortId(surface.sessionId) + ')')
          control.push(surface, target, true)
        } catch (err) {
          notice = err.message
        }
      }
      const pkgDelete = {
        title: 'Remove Package',
        confirmLabel: 'Remove',
        blockedMessage: 'Cannot remove the active berry.shell package.',
        question: targets => targets.length === 1
          ? 'Remove package "' + targets[0].pkg.name + '" (' + shortId(targets[0].pkg.activeDigest) + ') from this runtime?'
          : 'Remove ' + targets.length + ' selected packages from this runtime?',
        remove: async (targets, s, marks) => {
          let removed = 0, firstFailure
          for (const row of targets) {
            s.throwIfAborted()
            try {
              const result = await env.session.removePackage(row.id, s)
              if (result.removed) removed++
              marks.delete(row.id)
            } catch (err) {firstFailure ??= row.id + ' · ' + err.message}
          }
          notice = targets.length === 1 && removed === 1
            ? 'Removed ' + targets[0].pkg.name
            : 'Removed ' + removed + ' of ' + targets.length + (firstFailure ? ' · ' + firstFailure : '')
        },
      }
      const deploymentsPage = pkg => {
        const depMarked = new Set()
        let depNotice
        return async stop => {
          const {items} = await env.session.listPackageDeployments(pkg.name, 25, undefined, stop)
          const active = items.find(d => d.active)
          return {
            title: pkg.name + ' · Deployments',
            batch: {marked: depMarked},
            notice: depNotice ?? 'Enter rollback · Ins select · F8 delete · Esc back',
            delete: {
              title: 'Delete Deployment',
              confirmLabel: 'Delete',
              blockedMessage: 'Cannot delete the active deployment; roll back or remove the package first.',
              question: targets => targets.length === 1
                ? 'Delete deployment #' + targets[0].deployment + ' (' + shortId(targets[0].digest) + ') of "' + pkg.name + '"?'
                : 'Delete ' + targets.length + ' selected deployments of "' + pkg.name + '"?',
              remove: async (targets, s, marks) => {
                let deleted = 0, firstFailure
                for (const row of targets) {
                  s.throwIfAborted()
                  try {
                    const result = await env.session.deletePackageDeployment(pkg.name, row.deployment, s)
                    if (result.deleted) deleted++
                    marks.delete(row.id)
                  } catch (err) {firstFailure ??= '#' + row.deployment + ' · ' + err.message}
                }
                depNotice = 'Deleted ' + deleted + ' of ' + targets.length + (firstFailure ? ' · ' + firstFailure : '')
              },
            },
            items: items.map((d, i) => {
              return {
                id: 'dep:' + d.id,
                label: '#' + d.id,
                deployment: d.id,
                digest: d.digest,
                markable: !d.active,
                cells: ['#' + d.id, shortId(d.digest), d.active ? 'active' : ''],
                initial: i === 0,
                action: async s => {
                  if (d.digest === active?.digest) {depNotice = pkg.name + ' is already at deployment #' + d.id; return}
                  const ok = await control.confirm({
                    title: 'Rollback Package',
                    question: 'Rollback "' + pkg.name + '" to deployment #' + d.id + ' (' + shortId(d.digest) + ')?',
                    confirmLabel: 'Rollback',
                    cancelLabel: 'Cancel',
                  })
                  if (!ok || s.aborted) return
                  try {
                    await env.session.rollbackPackage(pkg.name, d.id, s)
                    notice = 'Rolled back ' + pkg.name + ' to #' + d.id
                    return 'pop'
                  } catch (err) {depNotice = err.message}
                },
              }
            }),
            table: {headers: ['Deploy', 'Digest', 'State'], flex: 1, optional: [2]},
          }
        }
      }
      await mountListPane(sdk, viewport, control, signal, async stop => {
        const {items: packages} = await env.session.listPackages(100, undefined, stop)
        const byName = new Map(packages.map(p => [p.name, p]))
        return {
          title: 'Packages',
          batch: {marked},
          delete: pkgDelete,
          items: packages.map(p => {
            const row = {id: p.name, label: p.name, pkg: p, markable: p.name !== 'berry.shell'}
            return {
              ...row,
              cells: [p.name, p.main || '—', shortId(p.activeDigest)],
              action: p.main ? launchPackage(p, 'self') : () => control.push(packageInspectorSurface(p.name), 'self'),
              options: () => ({
                title: p.name,
                notice: 'Enter select · ← back',
                items: [
                  ...(p.main ? [
                    {id: 'run-self', label: 'Run here', action: launchPackage(p, 'self')},
                    {id: 'run-other', label: 'Run in opposite pane', action: launchPackage(p, 'other')},
                  ] : []),
                  {id: 'inspect', label: 'Inspect package', action: () => control.push(packageInspectorSurface(p.name), 'self')},
                  {id: 'deployments', label: 'Deployments & rollback', page: deploymentsPage(p)},
                  ...(row.markable ? [{id: 'remove', label: 'Remove package', action: s => confirmDelete(control, pkgDelete, [row], s, marked)}] : []),
                ],
              }),
            }
          }),
          table: {headers: ['Package', 'Main', 'Digest'], flex: 0, optional: [2, 1]},
          notice: notice ?? 'Enter run · Ins select · F3 inspect · F5 other · F7 history · F8 remove',
          overlays: {f7: selected => selected?.pkg && deploymentsPage(selected.pkg)},
          keys: {
            f3: selected => {
              const pkg = selected && byName.get(selected.id)
              return pkg ? () => control.push(packageInspectorSurface(pkg.name), 'self') : undefined
            },
            f5: selected => {
              const pkg = selected && byName.get(selected.id)
              return pkg?.main ? launchPackage(pkg, 'other') : undefined
            },
          },
        }
      })
    },
  })

  // Direct out-of-band masked credential input: writes straight to PUT /secrets/:name
  // without passing plaintext through session ports, History, or LLM context.
  const secretPromptSurface = onSaved => ({
    route: ['secret-prompt'],
    title: 'Set runtime secret',
    async mount(viewport, control, signal) {
      const {LineEditor, sanitizeLine} = sdk
      const nameEditor = new LineEditor(10)
      const valueEditor = new LineEditor(10)
      if (viewport.saved?.name) nameEditor.set(viewport.saved.name)
      let step = viewport.saved?.step ?? 'name'
      viewport.remember(() => ({name: nameEditor.draft, step}))
      let status = step === 'value' ? 'Enter masked value · Enter save · Esc cancel' : 'Uppercase env name (e.g. MY_API_KEY) · Enter next · Esc cancel'
      const draw = () => {
        if (signal.aborted) return
        const name = fieldRow(sdk, {label: 'Name:', editor: nameEditor}, step === 'name', viewport.columns, 9)
        const value = fieldRow(sdk, {label: 'Value:', editor: valueEditor, mask: true}, step === 'value', viewport.columns, 9)
        drawFieldPage(viewport, 'Set runtime secret (direct host custody)',
          'Plaintext is masked and written straight to the host vault, bypassing session history.', [name, value], status)
      }
      const unresize = viewport.onResize(draw)
      const unlisten = viewport.listen(event => {
        if (event.type === 'eof') {control.pop(); return}
        const active = step === 'name' ? nameEditor : valueEditor
        if (event.type === 'text') {active.insert(sanitizeLine(event.text)); draw(); return}
        if (event.type !== 'key') return
        if (event.key === 'enter') {
          if (step === 'name') {
            if (!/^[A-Z][A-Z0-9_]*$/.test(nameEditor.draft.trim())) {status = 'Use an uppercase env name like API_KEY'; draw(); return}
            step = 'value'
            status = 'Enter masked value · Enter save · Esc cancel'
            draw()
            return
          }
          const name = nameEditor.draft.trim()
          const value = valueEditor.draft
          if (!value) {status = 'Value cannot be empty'; draw(); return}
          status = 'Saving…'
          draw()
          void env.session.setSecret(name, value, signal).then(async () => {
            const notify = onSaved ?? control.notice
            notify('Saved secret ' + name)
            control.pop()
          }, err => {status = sanitizeLine(err?.message || 'Failed to save secret'); draw()})
          return
        }
        active.edit(event.key)
        draw()
      })
      try {
        draw()
        await new Promise(resolve => {
          if (signal.aborted) {resolve(); return}
          signal.addEventListener('abort', () => resolve(), {once: true})
        })
      } finally {unresize(); unlisten()}
    },
  })

  const browserLoginSurface = (name, start, poll, cancel, onDone) => ({
    title: name + ' · Browser sign-in',
    async mount(viewport, control, signal) {
      let status = 'Opening your browser…', url = '', attempt
      const draw = () => viewport.draw([
        h(Line, {bold: true}, 'Sign in to ' + name),
        h(Line, null, status),
        ...(url ? sdk.wrapPlain(url, viewport.columns).map(line => h(Line, null, line)) : []),
      ], undefined, h(Line, {dimColor: true}, 'Esc cancel'))
      const unresize = viewport.onResize(draw)
      const closed = new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}))
      try {
        draw()
        const initial = await start(signal)
        attempt = initial.loginId
        let state = initial
        url = initial.url
        while (!signal.aborted && state.status !== 'completed') {
          status = 'Continue in your browser, or open this URL:'
          draw()
          await new Promise(resolve => {
            const done = () => {clearTimeout(timer); signal.removeEventListener('abort', done); resolve()}
            const timer = setTimeout(done, 500)
            signal.addEventListener('abort', done, {once: true})
          })
          signal.throwIfAborted()
          state = await poll(attempt, signal)
          if (state.status === 'failed') throw new Error(state.error || 'Sign-in failed')
        }
        signal.throwIfAborted()
        await onDone(state, signal)
        control.pop()
      } catch (error) {
        if (signal.aborted) return
        url = ''
        status = sdk.sanitizeLine(error.message)
        draw()
        await closed
      } finally {
        if (attempt) void cancel(attempt).catch(() => {})
        unresize()
      }
    },
  })

  function flattenConfig(obj, prefix = '') {
    const out = []
    for (const [k, v] of Object.entries(obj ?? {})) {
      const path = prefix ? prefix + '.' + k : k
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...flattenConfig(v, path))
      else out.push({path, value: v})
    }
    return out
  }

  const secretDetails = s => documentSurface(sdk, s.name, () => ({
    title: 'Secret metadata · ' + s.name,
    rows: width => inspectorRows(sdk, [['Name', s.name], ['Uses', s.uses.join(', ')], ['Value', '(redacted — never readable)']], [], width),
  }), ['secret', s.name])

  const runtimeSurface = initial => ({
    modal: true, route: ['runtime'],
    title: 'Runtime',
    async mount(viewport, control, signal) {
      let notice
      const runtimeMarked = new Set()
      const configure = async ({config, revision}, stop) => {
        let submitted = false
        const fields = flattenConfig(config).map(({path, value}) => ({
          label: path, value: String(value), toggle: typeof value === 'boolean',
        }))
        await control.confirm({
          title: 'Configuration',
          fields,
          save: async values => {
            const patch = {}
            for (const [i, field] of fields.entries()) {
              if (field.value === values[i]) continue
              const raw = values[i].trim()
              const value = field.toggle ? raw === 'true' : raw === 'auto' ? raw : raw === 'null' ? null : Number(raw)
              if (!raw || typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid value for ' + field.label)
              const keys = field.label.split('.')
              let section = patch
              for (const key of keys.slice(0, -1)) section = section[key] ??= {}
              section[keys.at(-1)] = value
            }
            if (Object.keys(patch).length) {
              submitted = true
              const saved = await env.session.updateRuntimeConfig(revision, patch, stop)
              notice = 'Saved runtime configuration (rev ' + saved.revision + ')'
            }
          },
        })
        return submitted
      }
      const providerPage = provider => async stop => {
        const list = await env.session.providerConnections(provider, stop)
        const change = (request, signal) => env.session.changeConnection(provider, list.revision, request, signal)
        const use = item => async signal => {
          await change({action: 'activate', id: item.id}, signal)
          notice = 'Active connection: ' + item.label
          return 'pop'
        }
        const edit = (action, item) => async signal => {
          const fields = []
          if (action !== 'replace') fields.push({label: 'Name', value: item?.label || ''})
          if (action !== 'rename') fields.push({label: 'API key', mask: true})
          const saved = await control.confirm({title: (action === 'add' ? 'Add API key' : action === 'rename' ? 'Rename connection' : 'Replace API key'), fields,
            help: action !== 'rename' && list.keyUrl ? 'Get your key at ' + list.keyUrl : undefined,
            save: async values => {
              await change({action, id: item?.id, label: action !== 'replace' ? values[0] : undefined,
                value: action !== 'rename' ? values.at(-1) : undefined}, signal)
              notice = 'Saved connection for ' + provider
            }})
          if (item && saved) return 'pop'
        }
        const signIn = id => () => control.push(browserLoginSurface('ChatGPT',
          signal => env.session.providerLogin(provider, list.revision, id, signal),
          (attempt, signal) => env.session.providerLoginStatus(provider, attempt, signal),
          attempt => env.session.providerLoginCancel(provider, attempt), () => {notice = 'ChatGPT connection activated'}))
        const name = item => item.kind === 'chatgpt' ? item.label + ' · ChatGPT ' + item.id.slice(-6) : item.label
        const items = sdk.menuColumns(list.items.map(item => ({
          id: item.id, label: name(item), detail: item.active ? 'Active' : 'Saved', current: item.active,
          page: () => ({title: name(item) + ' · ' + provider, items: [
            {id: 'activate', label: 'Use this connection', action: use(item)},
            ...(item.kind === 'environment' ? [{id: 'env', label: 'Managed by your runtime environment', action: () => 'pop'}] : [
              item.kind === 'key' ? {id: 'replace', label: 'Replace API key', action: edit('replace', item)} : {id: 'sign-in', label: 'Sign in again and use', action: signIn(item.id)},
              {id: 'rename', label: 'Rename', action: edit('rename', item)},
              {id: 'remove', label: 'Remove connection', action: async signal => {
                if (await control.confirm({title: 'Remove connection', question: 'Remove ' + name(item) + ' from this runtime?', confirmLabel: 'Remove'})) {
                  await change({action: 'remove', id: item.id}, signal)
                  return 'pop'
                }
              }},
            ]),
          ]}),
        })))
        if (items.length) items.push({id: 'connections', label: '', separator: true})
        items.push({id: 'add', label: 'Add API key', action: edit('add')})
        if (list.login === 'chatgpt') {
          const returning = list.items.some(item => item.kind === 'chatgpt')
          items.push({id: 'sign-in', label: returning ? 'Add another ChatGPT account or workspace' : 'Sign in with ChatGPT', action: signIn()})
        }
        return {title: 'Connections · ' + provider, items,
          notice: sdk.connectionLabel(list.connected) + ' · ' + (list.reason || notice || 'Choose a saved connection or add one')}
      }

      const modelKindPage = kind => async stop => {
        const listSettings = await env.session.listRuntimeModels({kind}, stop)
        const items = sdk.modelMenuRows(listSettings.models).map(item => ({...item, action: async signal => {
          const selected = await env.session.selectRuntimeModel({kind, ...item.value}, signal)
          if (kind === 'generation') {
            observeGeneration(selected)
            // Explicit runtime default change clears a stale shell-level model override
            // so new Shell chats immediately reflect the newly chosen runtime default.
            if (readShellDefaults()?.model) {
              const {model: _dropped, ...rest} = readShellDefaults()
              updateShellDefaults(rest)
            }
          }
          if (initial === 'providers' && kind === 'generation') {
            control.notice('Default generation model: ' + item.label + ' (' + item.detail + ')')
            control.pop()
            return
          }
          notice = kind + ': ' + item.label + ' (' + item.detail + ')'
          return 'pop'
        }}))
        return {
          title: 'Select ' + kind + ' model',
          notice: items.length ? 'Enter select · Esc back' : 'No available models. Manage connections in Providers.',
          items,
        }
      }

      const providersPage = async s => {
        const latest = await env.session.listRuntimeModels(undefined, s)
        const currentGeneration = observeGeneration(latest)
        const anyConnected = latest.providers.some(p => p.connected)
        const items = []
        if (anyConnected && !currentGeneration) {
          items.push({
            id: 'model:generation',
            label: 'Default generation model',
            detail: 'Unconfigured',
            page: modelKindPage('generation'),
          })
          items.push({id: 'providers:sep', label: '', separator: true})
        }
        for (const row of sdk.providerMenuRows(latest.providers)) {
          items.push({...row, id: 'prov:' + row.id, page: providerPage(row.id)})
        }
        return {
          title: '',
          ...(anyConnected && !currentGeneration && {labelWidth: menuLabelWidth(sdk, items)}),
          notice: currentGeneration
            ? 'Enter manage connections · Esc back'
            : anyConnected
              ? 'Choose a default generation model or manage connections · Esc back'
              : 'Connect a provider to start chatting · Esc back',
          items,
        }
      }

      await mountListPane(sdk, viewport, control, signal, async stop => {
        const [[config, modelList], secrets] = await Promise.all([
          Promise.allSettled([env.session.readRuntimeConfig(stop), env.session.listRuntimeModels(undefined, stop)]),
          env.session.listSecrets(stop).catch(() => ({revision: '', items: []})),
        ])
        const items = []
        const cfg = config.value, models = modelList.value
        if (cfg) items.push({
          id: 'config',
          label: 'Configuration',
          detail: 'rev ' + cfg.revision,
          action: stop => configure(cfg, stop),
        })
        if (models) {
          observeGeneration(models)
          items.push({
            id: 'providers',
            label: 'Providers',
            page: providersPage,
          })
          const byKind = new Map(models.models.map(m => [m.kind, m]))
          for (const kind of models.kinds) {
            const current = byKind.get(kind)
            items.push({
              id: 'model:' + kind,
              label: 'Model (' + kind + ')',
              detail: current
                ? current.model + (current.config?.effort ? ' [' + current.config.effort + ']' : '') + (current.unavailable ? ' (unavailable)' : '')
                : 'Unconfigured',
              page: modelKindPage(kind),
            })
          }
        }
        items.push({
          id: 'secret:new',
          label: 'Set secret',
          detail: 'Add to host vault',
          action: () => control.push(secretPromptSurface(msg => {notice = msg}), 'self'),
        })
        for (const s of secrets.items ?? []) {
          items.push({
            id: 'secret:' + s.name,
            label: 'Secret ' + s.name,
            detail: s.uses.join(', '),
            secretName: s.name,
            markable: true,
            action: () => control.push(secretDetails(s), 'self'),
          })
        }
        return {
          title: 'Runtime',
          batch: {marked: runtimeMarked},
          delete: {
            title: 'Remove Secret',
            confirmLabel: 'Remove',
            blockedMessage: 'Select a secret row to remove.',
            question: targets => targets.length === 1
              ? 'Remove secret "' + targets[0].secretName + '" from host vault?'
              : 'Remove ' + targets.length + ' selected secrets from host vault?',
            remove: async (targets, s, marks) => {
              let removed = 0, firstFailure
              for (const row of targets) {
                s.throwIfAborted()
                try {await env.session.setSecret(row.secretName, null, s); removed++; marks.delete(row.id)}
                catch (err) {firstFailure ??= row.secretName + ' · ' + err.message}
              }
              notice = targets.length === 1 && removed === 1
                ? 'Removed secret ' + targets[0].secretName
                : 'Removed ' + removed + ' of ' + targets.length + ' secrets' + (firstFailure ? ' · ' + firstFailure : '')
            },
          },
          items,
          labelWidth: menuLabelWidth(sdk, items),
          notice: notice ?? config.reason?.message ?? modelList.reason?.message ?? 'Berry Cloud (TBA) · Enter edit/view · Ins select · F8 remove · Ctrl+R refresh',
        }
      }, undefined, initial === 'providers' ? [{page: providersPage, label: 'Providers'}] : [])
    },
  })

  function chooseLink(hrefs, follow, control) {
    control.push({title: 'Document links', popup: true, mount(viewport, menu, signal) {
      return mountListPane(sdk, viewport, menu, signal, () => ({title: 'Document links', notice: 'Enter follow · Esc back',
        items: hrefs.map(href => ({id: href, label: href, action() {menu.pop(); follow(href)}}))}))
    }})
  }

  const viewFile = (path, anchor) => documentSurface(sdk, path, async signal => {
    const file = await env.host.readFile(path, 0, 1000, signal)
    const suffix = file.next === undefined ? '' : '\n\n[Showing first ' + file.next + ' of ' + file.total_lines + ' lines]'
    return {title: path, text: file.content + suffix, markdown: /\.(md|markdown|mdown)$/i.test(path), anchor, choose: chooseLink,
      follow(href, control, viewport) {
        if (/^https?:\/\//i.test(href)) {
          control.notice(viewport.copy(new URL(href).href) ? 'Copied web link' : 'Clipboard unavailable')
          return
        }
        if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href)) throw new Error('Not a workspace link: ' + href)
        const [resource, fragment] = href.split(/#(.*)/s)
        const target = decodeURIComponent(resource)
        if (/[\\\x00-\x1f\x7f]/.test(target) || target.startsWith('//') || /^[a-z]:/i.test(target)) throw new Error('Invalid workspace link: ' + href)
        const base = target.startsWith('/') ? '.' : posix.dirname(path.replaceAll('\\', '/'))
        const resolved = target ? posix.join(base, target) : path
        const directory = /(?:\/|(?:^|\/)\.{1,2})$/.test(target)
        control.push(directory ? filesSurface(resolved.replace(/\/$/, '') || '.') : viewFile(resolved, decodeURIComponent(fragment ?? '')))
      }}
  }, anchor ? ['file', path, anchor] : ['file', path])

  function formatFileSnippet(path, res) {
    const rawLines = (res.content || '').split('\n')
    const total = res.total_lines ?? rawLines.length
    const maxLines = 12, maxChars = 600
    let preview = rawLines.slice(0, maxLines).join('\n')
    let truncated = total > maxLines || res.next !== undefined
    if (preview.length > maxChars) {preview = preview.slice(0, maxChars).trimEnd(); truncated = true}
    const header = truncated ? `File ${path} (preview, ${total} lines total):` : `File ${path}:`
    return `${header}\n\`\`\`\n${preview}${truncated ? '\n…' : ''}\n\`\`\``
  }

  const filesSurface = (currentPath = '.') => ({
    route: ['files', currentPath],
    title: 'Files · ' + currentPath,
    async mount(viewport, control, signal) {
      let notice
      const marked = new Set()
      const previous = control.previousSurface()?.route
      await mountListPane(sdk, viewport, control, signal, async stop => {
        const entries = []
        let offset = 0
        do {
          const page = await env.host.listFiles(currentPath, 1000, stop, offset)
          entries.push(...page.entries)
          offset = page.next
        } while (offset !== null)
        entries.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))
        if (currentPath !== '.') entries.unshift({name: '..', type: 'directory'})
        const items = entries.map(({name, type, bytes}) => {
          const parent = name === '..'
          const id = parent ? currentPath.split('/').slice(0, -1).join('/') || '.' : currentPath === '.' ? name : currentPath + '/' + name
          const directory = type === 'directory'
          const label = directory && !parent ? name + '/' : name
          const size = type === 'file' ? (bytes === undefined ? '—' : formatBytes(bytes))
            : directory ? '<DIR>' : '<' + type.toUpperCase() + '>'
          return {id, directory, label, cells: [label, size], markable: !parent,
            action() {
              notice = undefined
              if (parent && previous?.[0] === 'files' && previous[1] === id) control.pop()
              else control.push(directory ? filesSurface(id) : viewFile(id), 'self')
            }}
        })
        return {
          title: 'Files · ' + currentPath, items, backToCaller: previous?.[0] === 'file' || previous?.[0] === 'files',
          table: {headers: ['Name', 'Size'], flex: 0, rightAlign: 1, optional: [], repeat: true},
          batch: {marked},
          delete: {
            title: 'Delete File',
            confirmLabel: 'Delete',
            blockedMessage: 'Cannot delete parent directory "..".',
            question: targets => targets.length === 1
              ? 'Delete "' + targets[0].id + '" from workspace?'
              : 'Delete ' + targets.length + ' selected items from workspace?',
            remove: async (targets, s, marks) => {
              let deleted = 0, firstFailure
              for (const row of targets) {
                s.throwIfAborted()
                try {await env.host.deleteFile(row.id, s); deleted++; marks.delete(row.id)}
                catch (err) {firstFailure ??= row.id + ' · ' + err.message}
              }
              notice = 'Deleted ' + deleted + ' of ' + targets.length + (firstFailure ? ' · ' + firstFailure : '')
            },
          },
          notice: notice ?? 'Enter open · Ins select · F3 view · F5 send · F8 delete · Ctrl+Q preview',
          onSelect: selected => {
            if (!control.quickViewActive() || !selected) return
            if (!selected.directory) control.updateQuickView(selected.id, () => viewFile(selected.id))
          },
          keys: {
            f3: selected => selected && !selected.directory ? () => control.push(viewFile(selected.id), 'self') : undefined,
            f5: (selected, marks) => {
              const targets = selectedItems(items, selected, marks).filter(entry => !entry.directory)
              if (!targets.length) return
              return async s => {
                const opp = control.opposite()
                if (opp?.sessionId) {
                  try {
                    const parts = []
                    for (const entry of targets) {
                      const res = await env.host.readFile(entry.id, 0, 60, s)
                      parts.push(formatFileSnippet(entry.id, res))
                    }
                    const body = parts.join('\n\n')
                    if (opp.send) await opp.send(body)
                    else await env.api.writeSessionInput(opp.sessionId, {value: body, requestId: randomUUID()}, s)
                    marked.clear()
                    control.notice('Sent ' + (targets.length === 1 ? targets[0].label : targets.length + ' files') + ' to ' + shortId(opp.sessionId))
                  } catch (err) {notice = err.message}
                } else {
                  control.push(viewFile(targets[0].id), 'other', false)
                }
              }
            },
            'ctrl+q': selected => () => {
              control.toggleQuickView(() => selected && !selected.directory
                ? viewFile(selected.id)
                : documentSurface(sdk, 'Preview', () => ({title: 'Preview', text: 'Select a file to preview'})))
            },
          },
        }
      })
    },
  })

  const sessionsSurface = initialSessionId => ({
    route: ['sessions'],
    title: 'Sessions',
    async mount(viewport, control, signal) {
      let notice
      const marked = new Set()
      const focusTargetId = initialSessionId

      const executeDeleteSessions = async (targets, s) => {
        let deleted = 0, firstFailure
        for (const id of targets) {
          s.throwIfAborted()
          try {await env.api.deleteSession(id, s)}
          catch (err) {
            s.throwIfAborted()
            if (!sessionGone(err)) {
              firstFailure ??= shortId(id) + ' · ' + (err instanceof Error ? err.message : String(err))
              continue
            }
          }
          deleted++
          marked.delete(id)
          env.onSessionDeleted?.(id)
        }
        notice = 'Deleted ' + deleted + ' of ' + targets.length + (firstFailure ? ' · ' + firstFailure : '')
      }

      const sessionDelete = {
        title: 'Delete',
        confirmLabel: targets => targets.some(t => sdk.activeSessionStatuses.includes(t.status)) ? 'Stop & Delete' : 'Delete',
        question: targets => {
          const hasActive = targets.some(t => sdk.activeSessionStatuses.includes(t.status))
          return targets.length === 1
            ? (hasActive ? 'Stop and delete session ' : 'Delete session ') + shortId(targets[0].id) + '?'
            : (hasActive ? 'Stop and delete ' : 'Delete ') + targets.length + ' selected sessions?'
        },
        remove: (targets, s) => executeDeleteSessions(targets.map(t => t.id), s),
      }

      const stopIds = ids => async s => {
        let requested = 0, firstFailure
        for (const id of ids) {
          s.throwIfAborted()
          try {await env.api.stopSession(id, s); requested++}
          catch (err) {s.throwIfAborted(); firstFailure ??= shortId(id) + ' · ' + (err instanceof Error ? err.message : String(err))}
        }
        notice = 'Stopped ' + requested + ' of ' + ids.length + (firstFailure ? ' · ' + firstFailure : '')
      }

      const list = after => async stop => {
        // Pure read-only HTTP observation: zero journal writes, zero session wakeups.
        const page = await env.api.listSessions({sort: 'updated', limit: sdk.sessionPageLimit.maximum, after}, stop)
        const now = Date.now()
        const byId = new Map(page.items.map(r => [r.id, r]))
        const enterSession = r => () => {
          notice = undefined
          const previous = control.previousSurface?.()
          const surface = previous?.sessionId === r.id ? previous : openSession(r.id, r.title, r.status, r.agent)
          surface.applyTitle?.(r.title)
          if (surface === previous) control.pop()
          else control.push(surface, 'self', true)
        }
        const hasRunning = page.items.some(r => r.status === 'running' || r.status === 'starting' || r.status === 'cancelling')
        return {
          title: 'Sessions',
          pollMs: hasRunning ? 2500 : 30000,
          batch: {marked},
          delete: sessionDelete,
          items: page.items.map(r => {
            const label = r.title || shortId(r.id)
            const active = sdk.activeSessionStatuses.includes(r.status)
            const row = {id: r.id, label, markable: true, status: r.status}
            return {
              ...row,
              cells: [formatAge(r.updatedAt, now), label, r.agent || '—', statusLabel(r.status), shortId(r.id), r.persist ? 'Yes' : 'No'],
              initial: r.id === focusTargetId,
              action: enterSession(r),
              options: () => ({
                title: label,
                notice: 'Enter select · ← back',
                items: [
                  {id: 'open-other', label: 'Open in opposite pane', action: () => control.push(openSession(r.id, label, r.status, r.agent), 'other', true)},
                  {id: 'inspect', label: 'Inspect history & details', action: () => control.push(sessionInspectorSurface(sdk, env, r.id), 'self')},
                  ...(active ? [{id: 'stop', label: 'Stop', action: stopIds([r.id])}] : []),
                  {id: 'delete', label: active ? 'Stop & Delete' : 'Delete', action: s => confirmDelete(control, sessionDelete, [row], s, marked)},
                ],
              }),
            }
          }).concat(page.next ? [{id: 'more', label: 'More sessions…', cells: ['', 'More sessions…', '', '', '', ''], page: list(page.next)}] : []),
          table: {headers: ['Age', 'Title', 'Agent', 'Status', 'ID', 'Persist'], flex: 1, optional: [5, 4, 0, 2]},
          notice: notice ?? 'Enter/→ open · Ins select · F3 inspect · F4 packages · F6 stop · F8 delete',
          onSelect: selected => {
            if (!control.quickViewActive() || !selected || !byId.has(selected.id)) return
            control.updateQuickView(selected.id, () => sessionInspectorSurface(sdk, env, selected.id))
          },
          keys: {
            right: selected => {
              const r = selected && byId.get(selected.id)
              return r ? enterSession(r) : undefined
            },
            f3: selected => selected && byId.has(selected.id)
              ? () => control.push(sessionInspectorSurface(sdk, env, selected.id), 'self') : undefined,
            f4: () => () => control.push(packagesSurface(), 'self'),
            f5: selected => {
              const r = selected && byId.get(selected.id)
              if (!r) return
              return async s => {
                const opp = control.opposite()
                if (opp?.sessionId && opp.sessionId !== r.id) {
                  try {
                    const msg = `Inspect or continue from session ${shortId(r.id)} (${r.agent || 'agent'}, ${statusLabel(r.status)}${r.title ? ', "' + r.title + '"' : ''}).`
                    if (opp.send) await opp.send(msg)
                    else await env.api.writeSessionInput(opp.sessionId, {value: msg, requestId: randomUUID()}, s)
                    control.notice('Sent session ' + shortId(r.id) + ' to ' + shortId(opp.sessionId))
                  } catch (err) {notice = err.message}
                } else {
                  control.push(openSession(r.id, r.title || shortId(r.id), r.status, r.agent), 'other', true)
                }
              }
            },
            f6: (selected, marks) => {
              const ids = marks.size ? [...marks] : (selected && byId.has(selected.id) ? [selected.id] : [])
              return ids.length ? stopIds(ids) : undefined
            },
            'ctrl+q': selected => () => {
              const id = selected && byId.has(selected.id) ? selected.id : undefined
              control.toggleQuickView(() => id
                ? sessionInspectorSurface(sdk, env, id)
                : documentSurface(sdk, 'Preview', () => ({title: 'Preview', text: 'No session selected'})))
            },
          },
        }
      }
      await mountListPane(sdk, viewport, control, signal, list(), env.onSessionsChanged)
    },
  })

  const panels = {
    sessions: {label: 'Browse sessions', open: sessionsSurface},
    packages: {label: 'Installed packages', open: packagesSurface},
    files: {label: 'Workspace files', open: filesSurface, root: path => path === '.'},
    chat: {label: 'Chat', open: () => newShellChat()},
  }
  if (env.host?.available) panels.terminal = {label: 'Open terminal', open: openTerminal}

  function panelKind(surface) {
    if (!surface) return
    if (surface.sessionId || surface.route?.[0] === 'chat') return 'chat'
    if (surface.native) return 'terminal'
    const [kind, path] = surface.route ?? []
    const panel = panels[kind]
    if (panel && (!panel.root || panel.root(path))) return kind
  }

  const panelPicker = () => ({
    route: ['panels'], title: 'Choose panel', popup: true,
    mount(viewport, control, signal) {
      const current = panelKind(control.previousSurface())
      return mountListPane(sdk, viewport, control, signal, () => ({
        title: viewport.title, notice: 'Enter open · Esc back',
        items: Object.entries(panels).map(([id, panel]) => ({
          id, label: panel.label, current: current === id, action: () => control.openPanel(id),
        })),
      }))
    },
  })

  async function restore(route, signal) {
    if (!Array.isArray(route)) return
    const [kind, id] = route
    switch (kind) {
      case 'panels': return panelPicker()
      case 'runtime': return runtimeSurface()
      case 'file': return viewFile(id, route[2])
      case 'secret-prompt': return secretPromptSurface()
      case 'secret': {
        const secret = (await env.session.listSecrets(signal)).items.find(s => s.name === id)
        if (secret) return secretDetails(secret)
        return
      }
      case 'inspect': return sessionInspectorSurface(sdk, env, id)
      case 'package': return packageInspectorSurface(id)
      case 'terminal': return openTerminal(id, route[2])
      case 'session': {
        try {
          const row = await env.api.readSession(id, signal)
          return openSession(id, row.title, row.status, row.agent)
        } catch (err) {
          if (!sessionGone(err)) throw err
        }
      }
      default: return Object.hasOwn(panels, kind) ? panels[kind].open(id) : undefined
    }
  }
  const factory = {restore, panels, panelKind, panelPicker, runtime: runtimeSurface, viewFile, openSession, newShellChat, readGenerationModel, launch}
  return factory
}
