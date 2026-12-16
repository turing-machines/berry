import {documentSurface} from './document.mjs'

import {keyBarCells} from './key-bar.mjs'
import {shellTheme} from './theme.mjs'
import {ThemeProvider, h, render} from './ink.mjs'
import {PaneBody, WorkbenchView, dialogLayout, panelDialogFrame, paneChromeRows, paneTopOffset} from './view.mjs'

// Symmetric two-pane terminal compositor.
// Both slots own independent surface stacks; swapping, zooming, or hiding
// never restarts a live session, PTY, or draft.
export function createWorkbench(sdk, options) {
  const {TerminalInput, TerminalScreen, sanitizeLine} = sdk
  const {panels, panelPicker, panelKind, restore} = options.factory
  let app
  const exit = Promise.withResolvers()
  const firstViews = Promise.withResolvers()
  const saved = options.workspace?.view
  let selectedTheme = sdk.terminalThemes.find(p => p.name === saved?.theme) ?? sdk.systemTheme
  let theme
  const screen = new TerminalScreen(process.stdout, {focus: false})
  const stop = new AbortController()
  const lifetime = AbortSignal.any([options.signal, stop.signal])
  const consoleSlot = 2
  const slots = [
    {visible: true, stack: []},
    {visible: true, stack: []},
    {stack: []}, // Workspace terminal behind the panels, opened on first use.
  ]
  let focus = saved?.focus === 1 ? 1 : 0
  let beforeHide = saved?.beforeHide ?? [true, true]
  let notice = ''
  let noticeTimer = null
  let frame = null
  let bar = []
  let pointerPane
  let barWidth
  let quickView = null
  let dialog = null
  let restoring = true, saveTimer
  const tasks = new Set()

  const top = index => slots[index].stack.at(-1)
  const slotOf = entry => slots.findIndex(slot => slot.stack.includes(entry))
  const activeSlot = () => slots[0].visible || slots[1].visible ? focus : consoleSlot

  function save() {
    if (restoring || !options.workspace) return
    try {
      const primaryChatId = slots[0].stack.findLast(entry => entry.surface.sessionId)?.surface.sessionId
        ?? slots[1].stack.findLast(entry => entry.surface.sessionId)?.surface.sessionId
      const defaults = options.readDefaults?.()
      options.workspace.save({theme: selectedTheme.name, focus, beforeHide,
        ...(defaults && {defaults}),
        preview: quickView && {source: quickView.source, key: quickView.key, view: top(1 - quickView.source)?.readView()},
        slots: slots.map(slot => ({visible: slot.visible, stack: slot.stack
          .flatMap(entry => {
            const route = entry.surface.route
            return route && !entry.preview ? [{route, view: entry.readView()}] : []
          })}))}, primaryChatId)
    } catch (error) {showNotice('Could not save workspace · ' + error.message)}
  }

  function changed() {
    if (restoring || lifetime.aborted) return
    if (saveTimer) saveTimer.refresh()
    else saveTimer = setTimeout(() => {saveTimer = undefined; save()}, 150)
  }

  function widths() {
    const cols = screen.columns
    if (activeSlot() === consoleSlot) return [0, 0, cols]
    if (!slots[1 - focus].visible || cols < 78) return [focus === 0 ? cols : 0, focus === 1 ? cols : 0, 0]
    const left = Math.floor((cols - 3) / 2)
    return [left, cols - left - 3, 0]
  }

  const slotWidth = index => widths()[index] || screen.columns
  const paneHeight = () => Math.max(1, screen.rows - paneChromeRows)

  function showNotice(text) {
    notice = sanitizeLine(String(text || ''))
    if (noticeTimer) clearTimeout(noticeTimer)
    if (notice) {
      noticeTimer = setTimeout(() => {notice = ''; noticeTimer = null; refresh()}, 4000)
      noticeTimer.unref?.()
    }
    refresh()
  }

  function syncFocus() {
    const active = activeSlot()
    for (let index = 0; index < slots.length; index++) {
      const entry = top(index)
      if (!entry) continue
      const isFocused = active === index && !dialog
      if (entry.lastFocused !== isFocused) {
        entry.lastFocused = isFocused
        entry.focusChange?.(isFocused)
      }
    }
  }

  function draw() {
    if (restoring || lifetime.aborted) return
    const activeIndex = activeSlot()
    const presented = top(activeIndex)
    const panelDialog = presented?.modal && {frame: panelDialogFrame(screen.columns, screen.rows), title: slots[activeIndex].stack.filter(entry => entry.modal).map(entry => sanitizeLine(entry.title)).join(' → '), content: presented.content, footer: presented.footer}
    const panes = widths().map((width, index) => {
      const overlay = top(index)?.surface.popup && top(index).content
      const entry = slots[index].stack.findLast(entry => !entry.modal && !entry.surface.popup)
      const focused = activeIndex === index && !panelDialog
      const name = sanitizeLine(entry?.title ?? '')
      const title = index === consoleSlot ? name || 'Panels hidden' : '[' + (index + 1) + '] ' + name + (slots[1 - index].visible ? '' : ' [ZOOM]')
      return {index, width, title, focused, native: entry?.native, content: entry?.content, overlay}
    })
    const visible = panes.filter(pane => pane.width)
    const ready = pane => pane.content || pane.overlay || pane.native
    if (visible.every(ready) || dialog || panelDialog?.content) firstViews.resolve()
    if (!app && !notice && !dialog && !panelDialog?.content && !visible.some(ready)) return
    const active = top(activeIndex)
    if (barWidth !== screen.columns) {barWidth = screen.columns; bar = keyBarCells(barWidth)}
    let cursor
    if (!dialog && active?.cursor?.visible) {
      if (panelDialog) {
        cursor = {x: panelDialog.frame.body.left + active.cursor.col - 1, y: panelDialog.frame.body.top + active.cursor.row - 1}
      } else {
        const offset = activeIndex === 1 && panes[0].width ? panes[0].width + 3 : 0
        cursor = {
          x: offset + Math.max(0, Math.min(panes[activeIndex].width, active.cursor.col) - 1),
          y: Math.max(paneTopOffset, Math.min(paneTopOffset + paneHeight() - 1, paneTopOffset + active.cursor.row - 1)),
        }
      }
    }
    syncFocus()
    const preset = active?.themePreview ?? selectedTheme
    if (theme?.preset !== preset) theme = shellTheme(preset)
    const tree = h(ThemeProvider, {theme}, h(WorkbenchView, {sdk, columns: screen.columns, rows: screen.rows, panes, cells: bar, notice, cursor, dialog, panelDialog}))
    if (app) app.rerender(tree)
    else {
      screen.open()
      // The terminal viewer diffs complete rows. Column patches can split wide glyphs in the host VT.
      app = render(tree, {interactive: true, patchConsole: false, exitOnCtrlC: false,
        kittyKeyboard: {mode: 'disabled'}, maxFps: 60})
      app.waitUntilExit().then(exit.resolve, exit.reject)
    }
  }

  function refresh() {
    if (!frame && !lifetime.aborted) frame = setImmediate(() => {frame = null; draw()})
  }

  function notifyResize() {
    if (restoring || lifetime.aborted) return
    for (const [index, width] of widths().entries()) {
      const entry = top(index)
      if (width || quickView?.source === index) entry?.start?.()
      if (width) {
        if (entry?.surface.popup) {
          const under = slots[index].stack.at(-2)
          under?.start?.()
          under?.resize?.()
        }
        entry?.resize?.()
      }
    }
    refresh()
  }

  function clearQuickView() {
    if (!quickView) return
    const target = quickView.source === 0 ? 1 : 0
    quickView.request?.abort()
    quickView = null
    const stack = slots[target].stack
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].preview) {
        stack[i].stop.abort()
        stack.splice(i, 1)
      }
    }
    notifyResize()
  }

  function loadPreview(source, key, load) {
    if (!quickView || quickView.source !== source) return
    quickView.request?.abort()
    const request = new AbortController()
    quickView.key = key
    quickView.request = request
    const target = source === 0 ? 1 : 0
    Promise.resolve().then(load).then(surface => {
      if (lifetime.aborted || request.signal.aborted || quickView?.source !== source) return
      const view = quickView.saved?.key === key ? quickView.saved.view : undefined
      quickView.saved = undefined
      mountEntry(target, surface, false, {preview: true, view})
    }, () => {})
  }

  function removeEntry(entry) {
    const s = slotOf(entry)
    if (s < 0) return
    const stack = slots[s].stack
    const idx = stack.indexOf(entry)
    if (idx < 0) return
    const popup = stack[idx + 1]
    if (popup?.surface.popup) {popup.stop.abort(); stack.splice(idx + 1, 1)}
    stack.splice(idx, 1)
    changed()
    if (!stack.length) {
      if (lifetime.aborted) return
      if (s === consoleSlot) {
        if (activeSlot() === consoleSlot) setPanels(...beforeHide)
        return
      }
      // A pane never collapses into nothing or exits the shell when a surface ends.
      mountEntry(s, options.defaultSurface(s), false)
      return
    }
    if (!entry.surface.popup) top(s)?.resume?.()
    notifyResize()
  }

  function popEntry(entry) {
    const s = slotOf(entry)
    if (s < 0 || top(s) !== entry) return
    if (slots[s].stack.length === 1) return
    entry.stop.abort()
    removeEntry(entry)
  }

  function escapePanel(entry) {
    const index = activeSlot()
    if (index === consoleSlot || top(index) !== entry) return
    if (screenKind(entry) || slots[index].stack.length === 1) mountEntry(index, panelPicker(), false)
    else popEntry(entry)
  }

  function mountEntry(index, surface, focusTarget, {preview = false, view} = {}) {
    const slot = slots[index]
    const previous = top(index)
    if (surface.popup && !previous) return
    if (previous) {
      previous.lastFocused = false
      previous.focusChange?.(false)
    }
    if (preview) {
      const prev = slot.stack.at(-1)
      if (prev?.preview) {prev.stop.abort(); slot.stack.pop()}
    }
    const entry = {
      surface,
      modal: surface.modal || previous?.modal,
      readView: () => view,
      title: surface.title,
      native: Boolean(surface.native),
      stop: new AbortController(),
      content: null,
      cursor: undefined,
      accept: undefined,
      pendingInput: [],
      resize: undefined,
      resume: undefined,
      focusChange: undefined,
      lastFocused: undefined,
      preview,
    }
    slot.stack.push(entry)
    changed()
    const viewport = {
      saved: view,
      firstViews: firstViews.promise,
      modal: Boolean(entry.modal),
      popup: Boolean(surface.popup),
      title: surface.title,
      remember(read) {entry.readView = read},
      changed,
      get closing() {return lifetime.aborted},
      get columns() {if (entry.modal) return panelDialogFrame(screen.columns, screen.rows).body.width; const s = slotOf(entry); return s < 0 ? screen.columns : slotWidth(s)},
      get rows() {return surface.popup ? Math.max(1, Math.round(paneHeight() / 3)) : entry.modal ? panelDialogFrame(screen.columns, screen.rows).body.height : paneHeight()},
      get focused() {const s = slotOf(entry); return s >= 0 && top(s) === entry && activeSlot() === s && !dialog},
      draw(content, cursor, footer) {
        if (entry.stop.signal.aborted) return
        entry.content = footer && !entry.modal ? h(PaneBody, {footer}, content) : content
        entry.footer = footer
        entry.cursor = cursor
        refresh()
      },
      onResize(fn) {entry.resize = fn; return () => {if (entry.resize === fn) entry.resize = undefined}},
      onResume(fn) {entry.resume = fn; return () => {if (entry.resume === fn) entry.resume = undefined}},
      onFocus(fn) {entry.focusChange = fn; return () => {if (entry.focusChange === fn) entry.focusChange = undefined}},
      listen(fn, {native = false, captureEscape} = {}) {
        entry.accept = fn
        entry.captureEscape = captureEscape
        entry.native = native
        const pending = entry.pendingInput
        entry.pendingInput = undefined
        if (pending?.length) queueMicrotask(() => {
          for (const [event, raw] of pending) {
            if (entry.stop.signal.aborted || entry.accept !== fn || top(index) !== entry) break
            fn(event, raw)
          }
        })
        return () => {if (entry.accept === fn) {entry.accept = undefined; entry.captureEscape = undefined}}
      },
      copy(text) {return screen.copy(text)},
    }
    const control = {
      get theme() {return selectedTheme},
      previewTheme(preset) {entry.themePreview = preset; refresh()},
      selectTheme(preset) {selectedTheme = preset; refresh()},
      setTitle: title => {entry.title = title; refresh()},
      push(next, target = 'self', giveFocus) {
        const s = slotOf(entry); if (s < 0) return
        const dest = target === 'other' ? (s === 0 ? 1 : 0) : s
        if (quickView && dest === (quickView.source === 0 ? 1 : 0)) {
          // Navigating from a preview commits that document to the pane's back stack.
          if (dest === s && top(s) === entry) entry.preview = false
          clearQuickView()
        }
        const active = activeSlot() === s && top(s) === entry
        mountEntry(dest, next, active && (giveFocus ?? (target === 'self' || !top(dest))))
      },
      openPanel: (kind, id) => openPanel(entry, kind, id),
      focusOther: switchFocus,
      zoom: toggleOther,
      escape: () => escapePanel(entry),
      pop: () => popEntry(entry),
      previousSurface: () => {const s = slotOf(entry); return s < 0 ? undefined : slots[s].stack.at(-2)?.surface},
      opposite: () => {const s = slotOf(entry); return s < 0 ? undefined : top(s === 0 ? 1 : 0)?.surface},
      toggleQuickView(load) {
        const s = slotOf(entry); if (s < 0) return
        if (quickView?.source === s) {clearQuickView(); return}
        clearQuickView()
        if (!slots[1 - s].visible) togglePane(1 - s)
        quickView = {source: s, key: '', request: null}
        loadPreview(s, '__init__', load)
      },
      updateQuickView(key, load) {
        const s = slotOf(entry); if (s < 0) return
        if (!quickView || quickView.source !== s || top(s) !== entry || quickView.key === key) return
        loadPreview(s, key, load)
      },
      quickViewActive: () => {const s = slotOf(entry); return s >= 0 && quickView?.source === s},
      confirm: spec => openDialog(spec, entry.stop.signal, entry.modal),

      notice: showNotice,
      exit: () => stop.abort(),
    }
    entry.start = () => {
      entry.start = undefined
      const entrySignal = AbortSignal.any([lifetime, entry.stop.signal])
      const task = Promise.resolve().then(() => surface.mount(viewport, control, entrySignal)).catch(async err => {
        if (entrySignal.aborted) return
        const title = surface.title + ' · Error'
        entry.native = false
        await documentSurface(sdk, title, () => ({title, text: err instanceof Error ? err.message : String(err)})).mount(viewport, control, entrySignal)
      }).finally(() => {
        tasks.delete(task)
        if (!lifetime.aborted) removeEntry(entry)
      })
      tasks.add(task)
    }
    if (focusTarget) showSlot(index)
    else notifyResize()
  }

  function openDialog(spec, signal, inPanel) {
    if (signal.aborted || dialog) return Promise.resolve(false)
    return new Promise(resolve => {
      const fields = spec.fields?.map(field => {
        const editor = new sdk.LineEditor(1)
        editor.set(field.value ?? '')
        return {...field, editor}
      })
      const close = result => {
        signal.removeEventListener('abort', cancel)
        dialog = null
        refresh()
        resolve(result)
      }
      const cancel = () => close(false)
      const current = {
        inline: Boolean(inPanel && fields), title: spec.title, status: spec.help, question: spec.question ?? '', fields, field: fields?.length ? 0 : undefined,
        confirmLabel: spec.confirmLabel ?? (fields ? 'Save' : 'Delete'), cancelLabel: spec.cancelLabel ?? 'Cancel',
        selected: fields ? 0 : 1, resolve(result) {
          if (current.busy) return
          if (!result || !spec.save) {close(result); return}
          current.busy = true
          current.status = 'Saving…'
          refresh()
          Promise.resolve().then(() => spec.save(fields.map(field => field.editor.draft))).then(() => {
            if (dialog === current) close(true)
          }, error => {
            current.busy = false
            current.status = sanitizeLine(error.message)
            refresh()
          })
        },
      }
      signal.addEventListener('abort', cancel, {once: true})
      dialog = current
      refresh()
    })
  }

  function setPanels(left, right) {
    slots[0].visible = left
    slots[1].visible = right
    if (!slots[focus].visible && slots[1 - focus].visible) focus = 1 - focus
    if (!left && !right && !top(consoleSlot) && panels.terminal)
      mountEntry(consoleSlot, panels.terminal.open(), false)
    pointerPane = undefined
    syncFocus()
    notifyResize()
    changed()
  }

  function togglePane(index) {
    setPanels(index === 0 ? !slots[0].visible : slots[0].visible,
      index === 1 ? !slots[1].visible : slots[1].visible)
  }

  function toggleOther() {
    if (activeSlot() !== consoleSlot) togglePane(1 - focus)
  }

  function togglePanels() {
    if (activeSlot() === consoleSlot) setPanels(...beforeHide)
    else {
      beforeHide = [slots[0].visible, slots[1].visible]
      setPanels(false, false)
    }
  }

  function showSlot(index) {
    focus = index
    setPanels(index === 0 || slots[0].visible, index === 1 || slots[1].visible)
    top(index)?.resume?.()
  }

  function switchFocus() {
    if (slots[1 - focus].visible) showSlot(1 - focus)
  }

  function screenKind(entry) {
    if (!entry || entry.modal || entry.preview) return
    return panelKind(entry.surface)
  }

  function openPanel(entry, kind, id) {
    if (!Object.hasOwn(panels, kind)) return
    const source = slotOf(entry)
    if (source < 0 || source === consoleSlot || top(source) !== entry) return
    const choosing = entry.surface.popup
    if (choosing) {popEntry(entry); entry = top(source)}
    const matches = item => screenKind(item) === kind && (id === undefined || item.surface.route?.[1] === id)
    if (matches(entry)) return
    const other = 1 - source
    const peer = top(other)
    const [left, right] = widths()
    if (!choosing && left && right && matches(peer)) {showSlot(other); return}
    let dest = !choosing && left && right && entry.surface.send && !entry.native && !peer?.surface.sessionId && peer?.surface.route?.[0] !== 'chat' && !peer?.native ? other : source
    if (quickView) clearQuickView()
    // Reuse a specific terminal even when its viewer is under another panel.
    if (id !== undefined && slots[1 - dest].stack.some(matches)) dest = 1 - dest
    const stack = slots[dest].stack
    const start = choosing || id !== undefined ? stack.findLastIndex(matches) : -1
    if (start < 0) {
      mountEntry(dest, panels[kind].open(kind === 'sessions' ? entry.surface.sessionId : id), true)
      return
    }
    const end = stack.findIndex((item, index) => index > start && screenKind(item))
    const previous = top(dest)
    previous.lastFocused = false
    previous.focusChange?.(false)
    stack.push(...stack.splice(start, (end < 0 ? stack.length : end) - start))
    showSlot(dest)
  }

  function workbenchCommands(active) {
    const commands = {
      'alt+left': () => showSlot(0),
      'alt+right': () => showSlot(1),
      'ctrl+f1': () => togglePane(0),
      'ctrl+f2': () => togglePane(1),
      'ctrl+o': togglePanels,
      'alt+z': toggleOther,
      'alt+q': () => stop.abort(),
    }
    if (activeSlot() !== consoleSlot) {
      if (!active?.surface.popup) {
        commands['alt+s'] = () => openPanel(active, 'sessions')
        commands['alt+t'] = () => openPanel(active, 'terminal')
      }
      if (!active?.native || slots[1 - focus].visible) commands.tab = switchFocus
      commands['ctrl+p'] = toggleOther
    }
    if (!active || active.native) return commands
    commands['ctrl+l'] = () => {app?.clear(); draw()}
    return commands
  }

  function accept(event, sequence) {
    if (lifetime.aborted) return
    if (event.type === 'eof') {stop.abort(); return}
    if (restoring) return
    if (event.type !== 'focus' && (event.type !== 'mouse' || event.action !== 'move')) {firstViews.resolve(); changed()}
    if (dialog) {
      if (dialog.busy) return
      if (event.type === 'mouse') {
        if (event.action !== 'down') return
        const box = dialogLayout(sdk, screen.columns, screen.rows, dialog)
        if (dialog.fields && event.col > box.left && event.col <= box.left + box.width) {
          const index = event.row - box.firstFieldRow
          if (index >= 0 && index < box.capacity) {
            dialog.field = box.first + index
            const field = dialog.fields[dialog.field]
            if (field.toggle) field.editor.set(String(field.editor.draft !== 'true'))
            refresh()
            return
          }
        }
        if (event.row === box.buttonRow) {
          if (event.col >= box.confirmStart && event.col <= box.confirmEnd) {dialog.resolve(true); return}
          if (event.col >= box.cancelStart && event.col <= box.cancelEnd) {dialog.resolve(false); return}
        }
        return
      }
      if (dialog.fields) {
        const key = event.key
        const fields = dialog.fields
        if (key === 'escape') {dialog.resolve(false); return}
        if (key === 'tab' || key === 'shift+tab') {
          if (dialog.field != null) {dialog.field = undefined; dialog.selected = Number(key === 'shift+tab')}
          else if (dialog.selected === Number(key === 'tab')) dialog.field = 0
          else dialog.selected = 1 - dialog.selected
        } else if (key === 'up' || key === 'down') {
          if (dialog.field == null) dialog.field = key === 'up' ? fields.length - 1 : 0
          else if (key === 'down' && dialog.field === fields.length - 1) {dialog.field = undefined; dialog.selected = 0}
          else dialog.field = Math.max(0, dialog.field + (key === 'up' ? -1 : 1))
        } else if (dialog.field != null) {
          const field = fields[dialog.field]
          if (field.toggle && (key === 'enter' || event.text === ' ')) field.editor.set(String(field.editor.draft !== 'true'))
          else if (key === 'enter' || key === 'newline') {
            dialog.field = dialog.field + 1 < fields.length ? dialog.field + 1 : undefined
            dialog.selected = 0
          }
          else if (!field.toggle && event.type === 'text') field.editor.insert(sanitizeLine(event.text))
          else if (!field.toggle && key) field.editor.edit(key)
        } else if (key === 'left' || key === 'right') dialog.selected = 1 - dialog.selected
        else if (key === 'enter' || key === 'newline' || event.text === ' ') {dialog.resolve(dialog.selected === 0); return}
        refresh()
        return
      }
      if (event.type === 'key') {
        if (event.key === 'escape') {dialog.resolve(false); return}
        if (event.key === 'left' || event.key === 'right' || event.key === 'tab') {
          dialog.selected = 1 - dialog.selected
          refresh()
          return
        }
        if (event.key === 'enter' || event.key === 'newline') {
          dialog.resolve(dialog.selected === 0)
          return
        }
      }
      if (event.type === 'text') {
        const ch = event.text.toLowerCase()
        if (ch === 'y') {dialog.resolve(true); return}
        if (ch === 'n') {dialog.resolve(false); return}
      }
      return
    }
    const activeIndex = activeSlot()
    const active = top(activeIndex)
    if (event.type === 'key' && event.key === 'escape' && active && activeIndex !== consoleSlot && !active.captureEscape?.()) {
      escapePanel(active)
      return
    }
    if (active?.modal) {
      if (event.type === 'mouse') {
        const {body} = panelDialogFrame(screen.columns, screen.rows)
        const col = event.col - body.left, row = event.row - body.top
        if (col < 1 || col > body.width || row < 1 || row > body.height) return
        event = {...event, col, row}
      }
      if (active.accept) active.accept(event, sequence)
      else active.pendingInput?.push([event, sequence])
      return
    }
    if (event.type === 'key') {
      if (notice) {notice = ''; clearTimeout(noticeTimer); noticeTimer = null; refresh()}
      const commands = workbenchCommands(active)
      if (Object.hasOwn(commands, event.key)) {commands[event.key](); return}
    }
    if (event.type === 'mouse') {
      const captured = (event.action === 'drag' || event.action === 'up') && pointerPane === active
      if (event.action === 'down' || event.action === 'up') pointerPane = undefined
      if (!captured && event.row === screen.rows) {
        if (event.action !== 'down' || barWidth !== screen.columns || event.col < 1) return
        const cell = bar.find(item => event.col >= item.start && event.col <= item.end)
        if (!cell) return
        const commands = workbenchCommands(active)
        commands[cell.key]?.()
        return
      }
      if (!captured && event.row >= screen.rows - 1) return
      const [left, right] = widths()
      const divider = left && right ? left + 3 : 0
      if (!captured && divider && event.col > left && event.col <= divider) return
      const target = !captured && divider ? Number(event.col > divider) : activeIndex
      if (event.action === 'down' && target !== activeIndex) {focus = target; syncFocus(); refresh()}
      if (!captured && event.row <= paneTopOffset) return
      const entry = top(target)
      if (!entry) return
      if (event.action === 'down') pointerPane = entry
      const col = Math.max(1, Math.min(slotWidth(target), event.col - (target ? divider : 0)))
      entry.accept?.({...event, col, row: event.row - paneTopOffset}, sequence)
      refresh()
      return
    }
    if (!active) return
    if (active.accept) {
      active.accept(event, sequence)
      if (!active.native) refresh()
    } else if (active.pendingInput && (event.type === 'key' || event.type === 'text')) {
      // A focused surface can still be resolving its guest PTY. Keep input with that surface.
      if (active.pendingInput.length < 4096) active.pendingInput.push([event, sequence])
      else {
        active.pendingInput = undefined
        showNotice('Input discarded while opening panel')
      }
    }
  }

  return {
    openInOther(fromKind, surface, giveFocus = false) {
      const matches = e => fromKind === 'chat' ? (e.surface.route?.[0] === 'chat' || e.surface.route?.[0] === 'session') : e.surface.route?.[0] === fromKind
      const idx = slots[0].stack.some(matches) ? 1 : 0
      if (quickView && idx === (quickView.source === 0 ? 1 : 0)) clearQuickView()
      mountEntry(idx, surface, giveFocus && activeSlot() !== consoleSlot)
    },
    openModal(surface) {
      if (lifetime.aborted) return
      const idx = activeSlot() === consoleSlot ? focus : activeSlot()
      mountEntry(idx, surface, true)
    },
    closeSession(sessionId) {
      if (!sessionId) return
      for (const slot of slots) {
        for (const entry of [...slot.stack].reverse()) {
          if (entry.surface.sessionId === sessionId) {
            entry.stop.abort()
            removeEntry(entry)
          }
        }
      }
    },
    notice: showNotice,
    save,
    stop: () => stop.abort(),
    async run() {
      const keyboard = new TerminalInput(accept)
      const unresize = screen.onResize(notifyResize)
      try {
        keyboard.open()
        // Keep the composer reachable beneath a saved workspace consisting entirely of panels.
        if (saved?.slots && !saved.slots.some(slot => slot.stack.some(entry => entry.route[0] === 'chat' || entry.route[0] === 'session'))) {
          mountEntry(0, options.defaultSurface(0), false)
        }
        for (let i = 0; i < slots.length; i++) {
          const slot = saved?.slots?.[i]
          for (const entry of slot?.stack ?? []) {
            try {
              const surface = await restore(entry.route, lifetime)
              if (surface) {
                const sameChat = entry.route[0] !== 'chat' || surface.sessionId === options.workspace.session
                mountEntry(i, surface, false, {view: sameChat ? entry.view : undefined})
              }
            } catch (error) {
              lifetime.throwIfAborted()
              showNotice('Could not reopen pane · ' + error.message)
            }
          }
          if (i !== consoleSlot && !slots[i].stack.length) mountEntry(i, options.defaultSurface(i), false)
        }
        const visible = index => saved?.slots?.[index]?.visible !== false && (!saved?.zoomed || index === focus)
        setPanels(visible(0), visible(1))
        if (saved?.preview?.source === 0 || saved?.preview?.source === 1) {
          quickView = {source: saved.preview.source, key: null, request: null, saved: saved.preview}
          top(quickView.source)?.resume?.()
        }
        restoring = false
        save()
        notifyResize()
        draw()
        options.onReady?.()
        if (!lifetime.aborted) {
          lifetime.addEventListener('abort', () => exit.resolve(), {once: true})
          await exit.promise
        }
      } finally {
        firstViews.resolve()
        clearTimeout(saveTimer)
        save()
        stop.abort()
        if (dialog) {dialog.resolve(false); dialog = null}
        clearQuickView()
        for (const slot of slots) for (const entry of slot.stack) entry.stop.abort()
        await Promise.allSettled([...tasks])
        if (noticeTimer) clearTimeout(noticeTimer)
        if (frame) clearImmediate(frame)
        unresize()
        app?.unmount()
        keyboard.close()
        screen.close()
      }
    },
  }
}
