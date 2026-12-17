import {resolveSessionId, stopActiveSessions} from '../../sdk/client/session-control.ts'
import {menuLabelWidth, menuWindow} from './menu.mjs'

// A session opened before provider setup can have a selected
// generation default before it has a concrete session binding.
export function selectedModel(view) {
  return view.current ?? view.models.find(option => option.selected && (option.kind ?? 'generation') === 'generation')
}

// The editor owns the query. Only explicit acceptance can run a command or commit a setting.
export function composerMenu(sdk, editor, {factory, control, api, admittedId, signal, configure, draw, saved}) {
  const entries = [
    {label: '/new', detail: 'New chat', run: () => control.push(factory.newChat(false))},
    ...Object.entries(factory?.panels ?? {}).map(([kind, panel]) =>
      ({label: '/' + kind, detail: panel.label, run: () => control.openPanel(kind)})),
    {label: '/runtime', detail: 'Runtime settings', run: () => control.push(factory.runtime())},
    {label: '/theme', detail: 'Color theme', open: theme},
    {label: '/model', detail: 'Session model', argument: '', open: settings},
    {label: '/effort', detail: 'Reasoning effort', argument: '', open: settings},
    {label: '/focus', run: () => control.focusOther()},
    {label: '/zoom', run: () => control.zoom()},
    ...(factory?.panels?.files ? [{label: '/view', detail: 'Open document', argument: '<path>', run: path => control.push(factory.viewFile(path), 'other', false)}] : []),
    {label: '/stop', detail: 'Stop sessions', argument: '<session|all>', run: stop},
    {label: '/help', detail: 'Shell help', run: () => control.notice('Berry Shell: type / to choose a command · Esc back')},
    {label: '/quit', detail: 'Exit shell', run: () => control.exit()},
  ]
  async function stop(target) {
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    const request = id => api.stopSession(id, lifetime)
    if (target === 'all') {
      let failure
      const result = await stopActiveSessions(api, undefined, lifetime, request, (_, error) => {failure ??= error.message})
      control.notice('Stops accepted: ' + result.requested + ', failed: ' + result.failed + (failure ? ' · ' + failure : ''))
    } else {
      await request(await resolveSessionId(target, api, lifetime))
      control.notice('Stop requested for ' + target)
    }
    factory.notifySessionsChanged()
  }

  function picker(title, items, query, focus) {
    const labelWidth = menuLabelWidth(sdk, items)
    return {menu: new sdk.MenuSelection(items, query, focus), title, labelWidth, notice: '↑↓ select · Enter apply · Esc back'}
  }

  const listed = entries.filter(item => item.detail)
  const catalog = picker('', listed)
  const stack = []
  let owner, window

  function active() {
    if (stack.length) return stack.at(-1).menu
    if (!/^\/[^/\s]*$/.test(editor.draft)) {catalog.query = undefined; return}
    const query = editor.draft.toLowerCase()
    if (query !== catalog.query) {
      const fragment = query.slice(1)
      const matches = listed.filter(item => item.label.includes(fragment))
      const focus = matches.find(item => item.label === query) ?? matches.find(item => item.label.startsWith(query))
      catalog.menu = new sdk.MenuSelection(matches, '', focus)
      catalog.query = query
    }
    if (catalog.menu.total) return catalog.menu
  }

  function show(title, items, select, restore, slot, preview) {
    editor.set(restore?.query ?? '', restore?.cursor)
    const focus = restore?.id && items.find(item => item.id === restore.id)
    const page = picker(title, items, editor.draft, focus)
    stack.push({...page, select, preview, slot})
    preview?.(page.menu.selected?.value)
  }

  function close() {
    stack.at(-1)?.preview?.(undefined)
    stack.length = 0
    owner = undefined
    catalog.query = undefined
    editor.clear()
  }

  function back() {
    const frame = stack.pop()
    frame?.preview?.(undefined)
    if (stack.length) editor.set(stack.at(-1).menu.query)
    else if (owner) {
      editor.set(owner.query)
      active()?.focus(entries.find(item => item.label === owner.command))
      owner = undefined
    }
    else editor.clear()
  }

  function theme(rest, restore) {
    const items = sdk.terminalThemes.map(preset => ({id: preset.name, label: preset.name, detail: preset.mode, current: preset.name === control.theme.name, value: preset}))
    show('Color theme', items, preset => {
      control.selectTheme(preset)
      close()
    }, restore, undefined, preset => control.previewTheme(preset))
  }

  async function settings(rest, restore) {
    const request = owner
    show('Loading models…', [], undefined, restore)
    const sessionId = await admittedId()
    if (signal.aborted || owner !== request) return
    const view = await api.listSessionModels(sessionId, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
    if (signal.aborted || owner !== request) return
    stack.pop() // The catalog replaces its loading row; keep any text already typed.
    restore = {...restore, query: editor.draft, cursor: editor.cursor}
    request.restore = undefined
    const kind = request.command
    const slots = Object.values(view.slots ?? {}).filter(s => !s.pinned)
    const parts = rest.trim().split(/\s+/)
    const reset = kind === '/model' && parts[0] === 'reset'
    if (reset) parts.shift()
    const explicit = view.slots && Object.hasOwn(view.slots, parts[0]) ? parts.shift() : undefined
    const slot = restore?.slot ?? explicit ?? (slots.length === 1 ? slots[0].slot : undefined)
    const query = parts.join(' ')
    const update = async (target, change) => {
      close()
      const cfg = await api.configureSession(sessionId, {...(target && {slot: target}), ...change}, AbortSignal.any([signal, AbortSignal.timeout(15000)]))
      configure(cfg, {slot: target, change, singleSlot: slots.length <= 1})
    }
    const setModel = (target, model) => update(target, {model})
    if (reset) {await setModel(explicit, null); return}
    if (kind === '/effort') {
      const target = slot ? view.slots[slot] : view.slots?.default ?? slots[0]
      const levels = target?.settings?.effort
      if (!levels?.length) {close(); control.notice('Effort unsupported'); return}
      const current = target.config?.effort ?? 'default'
      const items = [...levels, 'default'].map(level => ({id: level, label: level, value: level === 'default' ? null : level, current: level === current}))
      const targetSlot = explicit ?? restore?.slot
      const select = value => update(targetSlot, {config: {effort: value}})
      if (query) {
        const level = query.toLowerCase()
        if (level === 'reset' || level === 'default') await select(null)
        else if (levels.includes(level)) await select(level)
        else {close(); control.notice('Unsupported effort "' + query + '"')}
        return
      }
      show('Select reasoning effort', items, select, restore, targetSlot)
      return
    }
    function models(target, filter, restore) {
      const binding = view.slots?.[target] ?? selectedModel(view)
      const role = binding?.kind ?? 'generation'
      const items = sdk.modelMenuRows(view.models.filter(option => (option.kind ?? 'generation') === role), binding)
      if (binding?.source === 'session') items.push({id: 'reset', label: 'Reset to default', value: null})
      const select = model => setModel(target, model)
      if (!items.length) {close(); control.notice('No models available'); return}
      show(target ? 'Select model (' + target + ')' : 'Select model', items, select, restore, target)
      if (filter) {
        editor.set(filter)
        const {menu} = stack.at(-1)
        menu.filter(filter)
        if (menu.uniqueMatch) return select(menu.uniqueMatch.value)
      }
    }
    if (slots.length > 1 && !query) {
      const items = slots.map(s => ({id: s.slot, label: s.slot, detail: s.provider + '/' + s.model, value: s.slot, initial: s.slot === (slot ?? 'default')}))
      show('Select model slot', items, target => models(target, ''), slot ? undefined : restore)
      if (!slot) return
    }
    return models(slot, query, restore)
  }

  async function run(item, rest = '', restore) {
    const query = active() === catalog.menu ? editor.draft : item.label
    close()
    if (item.argument && !rest) {editor.set(item.label + ' '); return}
    if (rest && item.argument === undefined) {control.notice(item.label + ' takes no arguments'); return}
    const request = {command: item.label, query: restore?.parent ?? query, restore}
    try {
      if (item.open) {owner = request; await item.open(rest, restore)}
      else await item.run(rest)
    } catch (error) {
      if (item.open && owner && owner !== request) return
      if (owner === request) close()
      if (!signal.aborted) control.notice(sdk.sanitizeLine(error.message))
    } finally {draw()}
  }

  return {
    restore() {
      const item = saved && entries.find(item => item.open && item.label === saved.command)
      if (item) void run(item, '', {...saved, query: editor.draft, cursor: editor.cursor})
      else if (saved?.id) active()?.focus(entries.find(item => item.label === saved.id))
    },
    snapshot() {
      const frame = stack.at(-1)
      if (frame) return {command: owner.command, parent: owner.query, slot: frame.slot ?? owner.restore?.slot,
        id: frame.menu.selected?.id ?? owner.restore?.id}
      const menu = active()
      if (menu) return {id: menu.selected?.label}
    },
    render({columns, rows}, bottom) {
      const menu = active()
      if (!menu || bottom < 1) {window = undefined; return}
      const frame = stack.at(-1)
      if (frame && menu.query !== editor.draft) {
        menu.filter(editor.draft)
        frame.preview?.(menu.selected?.value)
      }
      const height = Math.min(bottom, Math.max(1, Math.round(rows / 3)))
      window = menuWindow(sdk, {columns, rows: height, popup: true}, menu, frame ?? catalog)
      window.top = bottom - window.height
      return window
    },
    input(event) {
      const menu = active()
      if (event.type === 'key' && event.key === 'enter') {
        if (!menu) {
          if (!editor.draft.startsWith('/')) return false
          const [label, rest] = editor.draft.split(/\s(.*)/s)
          const command = label.toLowerCase()
          const item = entries.find(item => item.label === command)
          if (!item) {
            if (!/^\/[a-z][\w-]*$/i.test(label)) return false
            control.notice('Unknown command: ' + label)
            return true
          }
          run(item, rest?.trim())
        } else if (menu.selected) {
          if (!stack.length) run(menu.selected)
          else {
            const result = stack.at(-1).select(menu.selected.value)
            Promise.resolve(result).catch(error => control.notice(sdk.sanitizeLine(error.message)))
          }
        }
        return true
      }
      if (!menu) return false
      const frame = stack.at(-1)
      if (event.type === 'key' && event.key === 'escape') {back(); return true}
      if (event.type === 'mouse') {
        if (!window || event.row <= window.top || event.row > window.top + window.height) return false
        if (event.action === 'down') {
          const {item} = window.pointAt(event.col, event.row - window.top)
          if (!item) return true
          menu.focus(item)
        } else {menu.scroll(event.action, window.capacity); return true}
      } else if (!menu.move(event.key, window?.list.length || 1)) return false
      frame?.preview?.(menu.selected?.value)
      return true
    },
    get open() {return Boolean(active())},
  }
}
