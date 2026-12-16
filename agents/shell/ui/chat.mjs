import {editDiff} from './diff.mjs'
import {HISTORY_PREFETCH_PAGES, HistoryWindow, isCommand, projectRawEntries, readField} from './history.mjs'
import {composerMenu, selectedModel} from './composer-menu.mjs'
import {formatDuration, formatTokenUsage, messageLayout, shortId} from './messages.mjs'
import {chatBody, copySelection, drawChat, selectMouse} from './view.mjs'

function toolChanges(ev) {
  const input = ev.input
  if (ev.binding === 'files.write' && typeof input?.content === 'string') {
    const text = input.content
    let added = Number(Boolean(text) && !text.endsWith('\n'))
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) added++
    return {added}
  }
}

// Codex-style [activeVerb, completedVerb, target] triples for every tool.
function formatToolParts(ev) {
  const b = ev.binding
  const inp = ev.input && typeof ev.input === 'object' ? ev.input : {}
  if (b === 'files.read_text') return ['Reading', 'Read', inp.path || '']
  if (b === 'files.read_media') return ['Viewing', 'Viewed', inp.path || 'media']
  if (b === 'files.list') return ['Listing', 'Listed', inp.path || '.']
  if (b === 'files.inspect') return ['Inspecting', 'Inspected', inp.path || '.']
  if (b === 'files.search') return ['Searching', 'Searched', JSON.stringify(inp.query || '') + (inp.path && inp.path !== '.' ? ' in ' + inp.path : '')]
  if (b === 'files.edit') return ['Editing', 'Edited', inp.path || '']
  if (b === 'files.write') return ['Writing', 'Wrote', inp.path || '']
  if (b === 'files.delete') return ['Deleting', 'Deleted', inp.path || '']
  if (b === 'files.create_directory') return ['Creating', 'Created', inp.path || '']
  if (b === 'computer.exec') return ['Running', 'Ran', [inp.command, ...(Array.isArray(inp.args) ? inp.args : [])].filter(Boolean).join(' ')]
  if (b === 'computer.write_stdin') return ['Writing stdin', 'Sent stdin', inp.process_id || '']
  if (b === 'terminal.list') return ['Listing', 'Listed', 'terminals']
  if (b === 'terminal.open') return ['Opening', 'Opened', 'terminal' + (inp.command ? ' ' + inp.command : '')]
  if (b === 'terminal.read') return ['Reading', 'Read', 'terminal ' + shortId(inp.terminal_id)]
  if (b === 'terminal.type') return ['Typing', 'Typed', inp.chars ? JSON.stringify(inp.chars.slice(0, 32)) : Array.isArray(inp.keys) && inp.keys.length ? '[' + inp.keys.join(', ') + ']' : 'in terminal']
  if (b === 'terminal.close') return ['Closing', 'Closed', 'terminal ' + shortId(inp.terminal_id)]
  if (b === 'web.search') return ['Searching', 'Searched', JSON.stringify(inp.query || '')]
  if (b === 'web.fetch') return ['Fetching', 'Fetched', inp.url || '']
  if (b === 'package.list') return ['Listing', 'Listed', inp.runnable ? 'runnable packages' : 'packages']
  if (b === 'package.read') return ['Inspecting', 'Inspected', inp.name || 'package']
  if (b === 'package.run') return ['Running', 'Ran', inp.name || 'package']
  if (b === 'package.remove') return ['Removing', 'Removed', inp.name || 'package']
  if (b === 'runtime.config.read') return ['Reading', 'Read', 'runtime config']
  if (b === 'runtime.config.update') return ['Updating', 'Updated', 'runtime config']
  if (b === 'runtime.models.list') return ['Listing', 'Listed', 'runtime models']
  if (b === 'runtime.models.select') return ['Selecting', 'Selected', inp.model || inp.provider || 'model']
  if (b === 'session_list') return ['Listing', 'Listed', 'sessions']
  if (b === 'session_read') return ['Reading', 'Read', 'session ' + shortId(inp.sessionId)]
  if (b === 'session_wait') return ['Waiting', 'Waited', 'session ' + shortId(inp.sessionId)]
  if (b === 'session_configure') return ['Configuring', 'Configured', 'session ' + shortId(inp.sessionId)]
  if (b === 'session_rename') return ['Renaming', 'Renamed', inp.title ? JSON.stringify(inp.title) : 'session ' + shortId(inp.sessionId)]
  if (b === 'session_stop') return ['Stopping', 'Stopped', 'session ' + shortId(inp.sessionId)]
  if (b === 'session_delete') return ['Deleting', 'Deleted', 'session ' + shortId(inp.sessionId)]
  if (b === 'session_send') return ['Sending', 'Sent', 'session ' + shortId(inp.sessionId)]
  if (b === 'history_read_entries') return ['Reading', 'Read', 'history ' + shortId(inp.sessionId)]
  if (b === 'history_read_value') return ['Reading', 'Read', 'history value']
  if (b === 'context_read') return ['Reading', 'Read', 'saved output']
  if (ev.binding === 'watch_session' || ev.name === 'watch_session') return ['Watching', 'Watching', inp.label || shortId(inp.sessionId)]
  if (ev.binding === 'show_document' || ev.name === 'show_document') return ['Sharing', 'Shared', inp.path || 'document']
  if (ev.name === 'skill_list') return ['Listing', 'Listed', 'skills']
  if (ev.name === 'skill_read') return ['Reading', 'Read', 'skill ' + (inp.name || '') + (inp.topic ? ' (' + inp.topic + ')' : '')]
  if (ev.name === 'skill_check') return ['Checking', 'Checked', 'skill ' + (inp.path || '')]
  if (ev.name === 'skill_author') return ['Writing', 'Wrote', 'skill ' + (inp.name || '')]
  if (ev.name) return ['Running', 'Ran', ev.name + (inp.path ? ' ' + inp.path : '')]
  return ['Running', 'Ran', b.replace(/[.-]/g, '_')]
}

// A read can stop at the byte limit or EOF before the requested line limit.
// The exclusive zero-based end is the last one-based line shown in Shell.
function readRange(value) {
  const offset = value?.offset
  const end = value?.next ?? value?.total_lines
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(end) || end < 0) return ''
  if (offset >= end) return ' · 0 lines'
  return ':' + (offset + 1) + (end > offset + 1 ? '–' + end : '')
}

function toolResult(sdk, ev) {
  const parts = []
  if (ev.outcome?.status !== 'completed') {
    const raw = ev.outcome?.value
    parts.push(sdk.outcomeMessage(raw) || ev.outcome?.status || 'failed')
    if (ev.binding === 'web.fetch') {
      if (typeof raw?.text === 'string' && /^(?:text\/plain|application\/(?:[\w.+-]+\+)?json)(?:;|$)/i.test(raw.mediaType))
        parts.push(sdk.clipPlain(raw.text, 256))
    }
    return {status: 'failed', detail: sdk.sanitizeLine(parts.filter(Boolean).join(' · '))}
  }
  const val = ev.outcome.value
  let status = 'done'
  if (isCommand(ev.binding)) {
    if (val?.timedOut) parts.push('timed out')
    else if (val?.signal != null) parts.push('signal ' + val.signal)
    else if (typeof val?.exitCode === 'number') parts.push('exit ' + val.exitCode)
    if (val?.timedOut || val?.signal != null || val?.exitCode) status = 'failed'
  } else if (ev.binding === 'files.list' && Array.isArray(val?.entries)) parts.push(val.entries.length + ' entries')
  else if (ev.binding === 'files.search' && Array.isArray(val?.matches)) parts.push(val.matches.length + ' matches' + (val.next ? ' · more' : ''))
  else if (ev.binding === 'package.list' && Array.isArray(val?.items)) parts.push(val.items.length + ' packages')
  else if (ev.binding === 'package.run' && typeof val?.sessionId === 'string') parts.push(shortId(val.sessionId))
  else if (ev.binding === 'session_list' && Array.isArray(val?.items)) parts.push(val.items.length + ' sessions')
  else if (ev.binding === 'terminal.list' && Array.isArray(val?.items)) parts.push(val.items.length + ' terminals')
  const dur = formatDuration(ev.durationMs)
  if (dur) parts.push(dur)
  return {status, detail: parts.join(' · ')}
}

export function sessionGone(error) {
  const reason = error?.problem?.reason
  return reason === 'SESSION_NOT_FOUND' || reason === 'HISTORY_EXPIRED'
}

function titleFor(sessionId, agent, title) {
  if (!sessionId) return 'New Shell'
  const label = agent === 'berry.shell' ? 'Shell' : (agent || 'Session')
  return label + ' · ' + (title || shortId(sessionId))
}

const HISTORY_RESERVE_SCREENS = 3
// Keep visited pages around either a saved position or the live end.
const HISTORY_WINDOW_PAGES = 64

// Single event-to-transcript state machine shared by live chat panes and
// historical session inspection.
function createTranscript(sdk, {turnManaged = false, activeStatus = true} = {}) {
  const {retryMessage, sanitizeLine} = sdk
  const compactions = new Map(), progress = new Map()
  const state = {
    messages: [], pending: [], pendingTools: new Map(),
    activeStatus, turnManaged, version: 0, apply, replay,
    // A turn without a start timestamp is still busy. Only null means idle.
    get busy() {return this.activeStatus && this.turnStartedAt !== null},
    get activity() {
      if (!this.activeStatus) return
      if (compactions.size) return progress.get(compactions.values().next().value) || 'Compacting context'
      if (this.pending.length || this.busy || this.progressing || !this.turnManaged && this.pendingTools.size) return 'Working'
    },
  }

  function reset() {
    progress.clear()
    compactions.clear()
    state.messages.length = 0
    state.pendingTools.clear()
    state.partialHead = state.progressing = false
    state.activeStream = state.turnStartedAt = null
    state.version++
  }

  function finishTools(status) {
    for (const {entry} of state.pendingTools.values()) entry.status = status
    state.pendingTools.clear()
  }

  let position
  function push(entry) {
    if (position) entry.position = position
    state.activeStream = null
    state.messages.push(entry)
  }

  function apply(event, onSideEffect) {
    position = event.position
    if (event.type === 'retry' || event.type === 'progress') {
      // Progress belongs to the parent routine. It can arrive on either
      // side of the summary admission, including after a history replay.
      const update = event.value
      if (event.type === 'progress' && update.phase === 'running' && update.detail)
        progress.set(update.call, sanitizeLine(update.detail))
      if (!state.activeStatus || state.turnManaged && !state.busy) return
      if (event.type === 'progress') state.progressing = true
      else onSideEffect?.({type: 'notice', text: retryMessage(event.value)})
      return
    }
    if (event.type === 'activity') {
      const ev = event.value
      if (ev.phase === 'finished') progress.delete(ev.call)
      if (!ev.tool) {
        if (ev.phase === 'finished') {
          progress.delete(compactions.get(ev.call))
          compactions.delete(ev.call)
        } else if (ev.name === 'compaction') compactions.set(ev.call, ev.parent)
        if (ev.phase === 'finished' && ev.outcome?.status === 'completed' && ev.binding === 'session_stop') onSideEffect?.({type: 'sessions'})
        return
      }
      if (ev.phase === 'started') {
        const [rawActive, rawDone, rawTarget] = formatToolParts(ev)
        const activeVerb = sanitizeLine(rawActive)
        const verb = sanitizeLine(rawDone)
        const target = sanitizeLine(rawTarget)
        const entry = {
          role: 'tool',
          call: ev.call,
          activeVerb,
          verb,
          target,
          detail: '',
          status: 'running',
          ...((ev.binding === 'session_rename' || ev.binding === 'session_delete') && typeof ev.input?.sessionId === 'string' && {targetSessionId: ev.input.sessionId}),
          ...toolChanges(ev),
        }
        state.pendingTools.set(ev.call, {entry, edits: ev.binding === 'files.edit' ? ev.input?.edits : undefined})
        push(entry)
        return
      }
      if (ev.phase === 'finished') {
        const pending = state.pendingTools.get(ev.call)
        const entry = pending?.entry
        state.pendingTools.delete(ev.call)
        const ok = ev.outcome?.status === 'completed'
        if (entry) {
          Object.assign(entry, toolResult(sdk, ev))
          if (ok && ev.binding === 'files.read_text') entry.target += readRange(ev.outcome.value)
          if (ok && ev.binding === 'terminal.open' && typeof ev.outcome.value?.terminal_id === 'string') {
            entry.terminalId = ev.outcome.value.terminal_id
          }
          if (ok && Array.isArray(pending.edits)) Object.assign(entry, editDiff(pending.edits, entry.target, ev.outcome.value?.applied))
          state.version++
        }
        if (ok && onSideEffect) {
          const res = ev.outcome.value
          if (ev.binding === 'session_rename' && res && typeof res === 'object' && typeof res.title === 'string') {
            onSideEffect({type: 'renamed', sessionId: entry?.targetSessionId ?? ev.input?.sessionId, title: res.title})
          } else if (ev.binding === 'session_delete') {
            onSideEffect({type: 'deleted', sessionId: entry?.targetSessionId ?? ev.input?.sessionId})
          } else if (ev.binding === 'session_stop' || ev.binding === 'package.run') {
            onSideEffect({type: 'sessions'})
          }
        }
      }
      return
    }
    if (event.type === 'input') {
      if (state.turnManaged && event.value?.event === 'watch') return
      const text = typeof event.value === 'string' ? event.value.trim()
        : event.value && typeof event.value === 'object' ? JSON.stringify(event.value) : ''
      if (text) {
        push({role: 'user', text})
        state.progressing = true
      }
      return
    }
    if (event.type === 'outcome' || event.type === 'detached') {
      state.activeStream = null; state.turnStartedAt = null; state.activeStatus = false
      if (event.type === 'outcome' && event.value) {
        const out = event.value
        if (out.status === 'completed' && out.value !== null && out.value !== undefined) {
          const text = typeof out.value === 'string'
            ? out.value
            : '```json\n' + JSON.stringify(out.value, null, 2) + '\n```'
          if (!state.messages.some(m => m.role === 'assistant' && m.text === text)) push({role: 'assistant', text})
        } else if (out.status !== 'completed') {
          const detail = sdk.outcomeMessage(out.value) || JSON.stringify(out.value)
          push({role: 'notice', text: `Session ${out.status}: ${detail}`})
        }
      }
      return
    }
    if (event.type !== 'output') return
    const val = event.value
    if (val?.event !== 'title') state.progressing = false
    if (typeof val === 'string') {
      if (!val || (!state.activeStream && !val.trim())) return
      if (!state.activeStream) {
        if (!state.messages.length) state.partialHead = !state.busy
        state.activeStream = {role: 'assistant', ...(position && {position}), text: val.replace(/^\s*\n+/, '')}
        state.messages.push(state.activeStream)
      } else {
        state.activeStream.text += val
      }
      return
    }
    if (!val || typeof val !== 'object') return
    if (val.event === 'turn') {
      progress.clear()
      compactions.clear()
      state.turnManaged = true
      if (val.phase === 'start') {state.turnStartedAt = val.startedAt; state.activeStream = null}
      else if (val.phase === 'end') {
        state.turnStartedAt = null
        finishTools('done')
        if (val.reply) {
          const stream = state.activeStream
          // A turn can publish several replies. Its outcome describes only the last.
          if (!stream) push({role: 'assistant', text: val.reply})
          else if (stream.text !== val.reply) {
            if (val.reply.startsWith(stream.text) || val.reply.endsWith(stream.text)) stream.text = val.reply
            else {
              if (stream.text.endsWith(val.reply)) stream.text = stream.text.slice(0, -val.reply.length)
              push({role: 'assistant', text: val.reply})
            }
          }
          if (stream === state.messages[0] && stream?.text === val.reply) state.partialHead = false
        }
        state.activeStream = null
        state.version++
      } else if (val.phase === 'interrupted' || val.phase === 'failed') {
        state.turnStartedAt = null; state.activeStream = null
        finishTools('failed')
        push({role: 'notice', text: val.phase === 'interrupted' ? '■ Interrupted' : 'Failed: ' + (val.error || val.status)})
      }
      return
    }
    if (val.event === 'notice' && typeof val.text === 'string') {
      push({role: 'notice', text: val.text})
      return
    }
    if (val.event === 'title' && typeof val.title === 'string' && val.title.trim()) {
      onSideEffect?.({type: 'title', title: val.title.trim()})
      return
    }

    if (val.event === 'document' && typeof val.path === 'string') {
      push({role: 'notice', text: 'Document · ' + val.path})
      onSideEffect?.({type: 'document', path: val.path})
    }
  }

  function replay(primaryCall, entries, live = [], outcome) {
    reset()
    for (const event of projectRawEntries(entries, primaryCall)) apply(event)
    for (const event of live) apply(event)
    if (outcome) apply(outcome)
    if (!state.activeStatus) finishTools('done')
  }

  reset()
  return state
}

// The edge of a storage page can cut through one displayed block. Keep the
// unfinished block out of the viewport until the neighbouring page closes it.
function historyLayout(sdk, state, folds) {
  const layout = messageLayout(sdk, state, folds)
  return (width, version, before, after) => {
    const rows = layout(width, version)
    let start = 0, end = rows.length
    if (before && rows.length) {
      if (state.partialHead || state.messages[0]?.role === 'tool') {
        while (start < end && rows[start].position === rows[0].position) start++
      } else if (state.messages[0]?.role === 'user') start++
    }
    if (after && (state.activeStream || state.messages.at(-1)?.role === 'tool' || state.messages.at(-1)?.role === 'user')) {
      while (end > start && rows[end - 1].position === rows.at(-1).position) end--
    }
    return {rows: start || end !== rows.length ? rows.slice(start, end) : rows,
      leading: start ? rows[0].position : undefined, trailing: end < rows.length ? rows.at(-1).position : undefined}
  }
}

function rowAt(rows, anchor) {
  const first = rows.findIndex(row => row.position === anchor.position)
  if (first < 0) return -1
  let i = first
  while (i + 1 < rows.length && rows[i + 1].position === anchor.position && rows[i].line < anchor.line) i++
  return i
}

// Reconstruct the latest bounded transcript window for session inspection
// using the exact same paged history projection and reducer used by live chat.
export async function readSessionTranscript(sdk, api, sessionId, active, signal) {
  const primaryCall = sessionId + '/call/1'
  const window = new HistoryWindow(sdk, api, sessionId, primaryCall, 16)
  await window.open(undefined, signal)
  const summary = active ? null : await api.readSession(sessionId, signal).catch(() => null)
  const state = createTranscript(sdk, {activeStatus: active})
  state.replay(primaryCall, window.entries(), [], summary?.call?.outcome && {type: 'outcome', value: summary.call.outcome})
  return state.messages
}

// Single source of truth for EVERY chat surface in berry.shell — primary and
// sibling/reopened sessions execute the exact same metadata, model, paged
// history with infinite scroll up, live streaming, and composer code path.
export function createChatController(sdk, options) {
  const {LineEditor, ScrollableTranscript, sanitizeLine} = sdk
  const {api, lazy = false, manualStart = false, onOpenOther, onSessionsChanged, onSessionDeleted, onEnd} = options
  const workspace = sanitizeLine(process.env.BERRY_TERMINAL_WORKSPACE ?? '')
  let sessionId = options.sessionId
  const primaryCall = () => options.primaryCall || (sessionId && sessionId + '/call/1')
  const admission = sessionId ? null : Promise.withResolvers()
  // Eager admission can fail before the first send subscribes.
  admission?.promise.catch(() => {})
  const startTrigger = lazy && admission ? Promise.withResolvers() : null
  const admittedId = () => {
    startTrigger?.resolve()
    return sessionId ?? admission.promise
  }
  const newWindow = () => new HistoryWindow(sdk, api, sessionId, primaryCall())
  let tail
  const state = createTranscript(sdk, {turnManaged: options.agent === 'berry.shell'})
  const {pending} = state
  const unused = {inputTokens: 0, outputTokens: 0}
  let usage = sessionId ? undefined : unused
  let configuration, modelView = options.draftView
  let modelRead = 0
  const listeners = new Map()
  const liveEvents = []
  let projectedPages = 0
  let historyReady = !sessionId
  let metadataReady = Boolean(lazy && !sessionId)
  let loadingOlder = false, pageError = ''
  let finalOutcome = null
  let agent = options.agent || ''
  let sessionTitle = options.title || ''
  let activeControl = null
  let interruptedTurn = null
  const canInterrupt = () => state.busy && interruptedTurn !== state.turnStartedAt

  function finishHistory() {
    tail?.clear()
    projectedPages = 0
    liveEvents.length = 0
  }

  const buffered = () => tail && tail.size > projectedPages
  const complete = () => !tail || tail.before === null && !buffered()
  function publishHistory() {
    projectedPages = tail.size
    state.replay(primaryCall(), tail.entries(), liveEvents, finalOutcome)
    if (complete()) finishHistory()
    notify()
  }

  const notify = () => {for (const draw of listeners.keys()) draw()}

  async function loadOlder(signal, viewport) {
    if (loadingOlder || tail?.before == null) return
    loadingOlder = true
    let presented = viewport.firstViews
    const needsPages = prefetch => listeners.values().some(view => view.needsPages(prefetch))
    try {
      while (!signal.aborted && tail.before !== null && needsPages(true)) {
        if (presented && !needsPages(false)) {
          await presented
          presented = null
          if (signal.aborted) return
        }
        if (!await tail.extend(true, signal)) return
        pageError = ''
        if (needsPages(false) || needsPages(true) && (!tail.before || tail.size - projectedPages >= HISTORY_PREFETCH_PAGES)) publishHistory()
      }
    } catch (error) {
      if (!signal.aborted) {
        pageError = sanitizeLine(error.message)
        activeControl?.notice(pageError)
        notify()
      }
    } finally {
      loadingOlder = false
      if (signal.aborted) notify()
    }
  }

  // Live session configuration wins over any outstanding draft or catalog read.
  // A deferred binding has no concrete model in telemetry; resolve it once, not
  // on every usage update. Returning from settings can refresh that default.
  function applyConfiguration(next, signal) {
    const needsModel = !next.model && (!configuration || configuration.model)
    configuration = next
    if (next.model || needsModel) {modelView = undefined; modelRead++}
    if (needsModel) void refreshModel(signal)
  }

  function applyLive(event, onSideEffect) {
    if (event.type === 'input' && pending.length && event.value === pending[0].text) pending.shift()
    if (!complete() && (event.type === 'input' || event.type === 'output' || event.type === 'activity')) liveEvents.push(event)
    state.apply(event, onSideEffect)
  }

  function closeDeleted(error) {
    if (!sessionId || !sessionGone(error)) return false
    activeControl?.notice('Session ' + shortId(sessionId) + ' was deleted')
    onSessionDeleted?.(sessionId)
    return true
  }

  async function send(text) {
    text = text.trim()
    if (!text) return
    const write = async () => api.writeSessionInput(sessionId ?? await admittedId(), {value: text}, AbortSignal.timeout(60000))
    state.deliveryError = undefined
    const previous = pending.at(-1)?.delivery
    const delivery = previous ? previous.then(write, write) : write()
    const message = {role: 'user', text, delivery}
    pending.push(message)
    try {await delivery} catch (error) {
      const index = pending.indexOf(message)
      if (index < 0) return
      pending.splice(index, 1)
      if (closeDeleted(error)) return
      const prefix = error?.problem?.reason === 'BINDING_UNAVAILABLE' ? 'Message not accepted.' : 'Message delivery unconfirmed.'
      const detail = error?.message || 'Check session history before sending again.'
      state.deliveryError = {role: 'notice', text: sanitizeLine(prefix + ' ' + detail)}
      notify()
      throw error
    }
  }

  function applyTitle(nextTitle) {
    if (!nextTitle || nextTitle === sessionTitle) return
    sessionTitle = sanitizeLine(nextTitle)
    activeControl?.setTitle(titleFor(sessionId, agent, sessionTitle))
    onSessionsChanged?.()
  }

  async function refreshModel(signal) {
    if (configuration?.model) return
    const id = sessionId, request = ++modelRead
    let view
    try {
      if (id) {
        const models = await api.listSessionModels(id, signal)
        view = {model: agent === 'berry.shell' ? selectedModel(models) : models.current, config: models.config}
      } else if (options.readDraftView) {
        view = await options.readDraftView()
      }
    } catch {
      view = {error: 'Model unavailable'}
    }
    if (signal.aborted || id !== sessionId || request !== modelRead) return
    modelView = view
    notify()
  }

  async function start(factory, signal, viewport) {
    const handleSideEffect = effect => {
      if (effect.type === 'notice') {activeControl?.notice(effect.text); return}
      if (effect.type === 'title') {applyTitle(effect.title); return}
      if (effect.type === 'renamed') {
        if (effect.sessionId === sessionId) applyTitle(effect.title)
        else onSessionsChanged?.()
        return
      }
      if (effect.type === 'deleted') {
        if (effect.sessionId) onSessionDeleted?.(effect.sessionId)
        else onSessionsChanged?.()
        return
      }
      if (effect.type === 'sessions') {onSessionsChanged?.(); return}
      if (effect.type === 'document' && factory) {
        const surface = factory.viewFile(effect.path)
        if (activeControl) activeControl.push(surface, 'other', false)
        else onOpenOther?.(surface, false)
      }
    }
    try {
      async function readMetadata() {
        const summary = await api.readSession(sessionId, signal).catch(() => null)
        if (summary) {
          agent = summary.agent || agent
          if (agent === 'berry.shell') state.turnManaged = true
          if (summary.title) sessionTitle = sanitizeLine(summary.title)
          usage = summary.usage ?? unused
          state.activeStatus = sdk.activeSessionStatuses.includes(summary.status)
        }
        activeControl?.setTitle(titleFor(sessionId, agent, sessionTitle))
        if (!state.activeStatus && summary?.call?.outcome) finalOutcome = {type: 'outcome', value: summary.call.outcome}
        metadataReady = true
        notify()
      }
      let events
      if (!sessionId) {
        if (!modelView) void refreshModel(signal)
        if (startTrigger) {
          signal.throwIfAborted()
          signal.addEventListener('abort', startTrigger.resolve, {once: true})
          await startTrigger.promise
          signal.removeEventListener('abort', startTrigger.resolve)
          signal.throwIfAborted()
        }
        events = options.start(signal)
        const {value} = await events.next()
        signal.throwIfAborted()
        sessionId = value.value.sessionId
        admission.resolve(sessionId)
        if (!configuration?.model && !modelView) void refreshModel(signal)
        viewport?.changed?.()
        metadataReady = true
        activeControl?.setTitle(titleFor(sessionId, agent, sessionTitle))
        onSessionsChanged?.()
        notify()
      } else {
        tail = newWindow()
        const [revision] = await Promise.all([tail.open(undefined, signal), readMetadata()])
        // A send during open may already be in this snapshot, before the live stream.
        while (pending.length) {
          const receipt = await pending[0].delivery.catch(() => null)
          if (!receipt || receipt.revision > revision) break
          pending.shift()
        }
        while (!tail.head && tail.before) await tail.extend(true, signal)
        historyReady = true
        publishHistory()
        if (!configuration?.model) void refreshModel(signal)
        if (!state.activeStatus) return
        // A row offset belongs to the captured head. Restore it before applying newer events.
        await Promise.all(Array.from(listeners.values(), view => view.offsetRestored))
        events = api.streamSessionEvents(sessionId, {after: tail.head ?? undefined, includeInput: true}, signal)
      }
      for await (const event of events) {
        if (event.type === 'telemetry') {
          if (event.value.usage) usage = event.value.usage
          applyConfiguration(event.value, signal)
        } else if (event.type === 'activity' && event.value.tool && event.value.binding === 'files.edit' && event.value.phase === 'started' && event.position) {
          // The live activity stream can abbreviate long strings. Read the admitted edit at its recorded position.
          const page = await api.history.readEntries(sessionId, {from: event.position, limit: 1}, signal).catch(() => null)
          signal.throwIfAborted()
          const record = page?.entries[0]
          const input = record?.position === event.position ? await readField(api.history, sessionId, record, 'input', signal) : undefined
          applyLive({...event, value: {...event.value, input: input?.edits ? input : {path: event.value.input?.path}}}, handleSideEffect)
        } else applyLive(event, handleSideEffect)
        notify()
        if (event.type === 'outcome' || event.type === 'detached') {
          finalOutcome = event
          onEnd?.(event)
          return event
        }
      }
      notify()
    } catch (err) {
      admission?.reject(err)
      if (!signal.aborted) {
        if (!historyReady) {finishHistory(); metadataReady = historyReady = true}
        if (closeDeleted(err)) return
        const msg = err instanceof Error ? err.message : String(err)
        if (!sessionId) pageError = 'Could not create session: ' + sanitizeLine(msg)
        activeControl?.notice?.(pageError || sanitizeLine(msg))
        notify()
      }
    }
  }

  function surface(factory) {
    return {
      get route() {return sessionId ? ['session', sessionId] : lazy ? ['chat'] : undefined},
      get title() {return titleFor(sessionId, agent, sessionTitle)},
      applyTitle,
      get sessionId() {return sessionId},
      send,
      async mount(viewport, control, signal) {
        activeControl = control
        const syncTitle = () => control.setTitle(titleFor(sessionId, agent, sessionTitle))
        syncTitle()
        const unresume = viewport.onResume?.(() => {syncTitle(); void refreshModel(signal)})
        const saved = viewport.saved
        const editor = new LineEditor(100, saved?.editor)
        const transcript = new ScrollableTranscript()
        const folds = new Set(saved?.expanded)
        let bookmark = saved?.anchor
        let seeking = Boolean(bookmark)
        let nearby, tailReader, extending, direction = 0, appended = []
        let motion = 0, pendingUp = bookmark ? 0 : saved?.offset ?? 0
        const offsetRestore = pendingUp > 0 ? Promise.withResolvers() : null
        let toggleVersion = 0
        const draftSelection = new ScrollableTranscript()
        let selection = transcript
        let geometry, lastTotal = 0, lastWidth, measuredPages
        let bar = bookmark && {contentHeight: bookmark.total, scrollOffset: bookmark.top}
        const layout = historyLayout(sdk, state, folds)
        const stop = new AbortController()
        const lifetime = AbortSignal.any([signal, stop.signal])
        let seekStop
        function retainVisited() {
          if (tailReader && !complete() && tailReader.size > tail.size) tail.copyFrom(tailReader)
          tailReader = undefined
        }
        function beginWindow() {
          retainVisited()
          seekStop?.abort()
          seekStop = new AbortController()
          const window = newWindow()
          window.signal = AbortSignal.any([lifetime, seekStop.signal])
          return window
        }
        const width = () => Math.max(1, viewport.columns - 1)
        const reserve = () => viewport.rows * HISTORY_RESERVE_SCREENS
        viewport.remember(() => {
          flushMotion()
          return {editor: editor.snapshot(), expanded: [...folds], anchor: bookmark,
            offset: bookmark ? undefined : transcript.offset + (Number.isFinite(pendingUp) ? pendingUp : 0), picker: palette.snapshot()}
        })

        function moveBar(from, to, end = transcript.top + transcript.offset) {
          if (!nearby) {bar = undefined; return}
          if (!bar || from === to) return
          const body = transcript.bodyRows
          const range = Math.max(1, bar.contentHeight - body)
          if (!nearby.before && !nearby.after && (from === 0 || to === 0)) {
            bar = {contentHeight: end + body, scrollOffset: to}
          } else if (to < from && !nearby.before) {
            bar = {contentHeight: range + body, scrollOffset: bar.scrollOffset * to / from}
          } else if (to > from && !nearby.after) {
            bar = {contentHeight: range + body, scrollOffset: range - (range - bar.scrollOffset) * (end - to) / (end - from)}
          } else {
            // Leave room for the unknown edge. Extending the estimate moves the thumb only with input.
            const offset = bar.scrollOffset + to - from
            const floor = Math.min(body, Math.max(1, bar.scrollOffset))
            const extra = to < from ? Math.max(0, floor - offset) : 0
            bar = {contentHeight: Math.max(range + extra, offset + body) + body, scrollOffset: offset + extra}
          }
        }

        const scroll = rows => {
          direction = Math.sign(rows)
          if (rows === -Infinity || rows < 0 && nearby && nearby.after === null && transcript.offset <= -rows) {
            seekStop?.abort()
            retainVisited()
            if (nearby || seeking) geometry = undefined
            nearby = bookmark = bar = undefined
            appended = []
            seeking = false
            pendingUp = 0
            transcript.scrollToBottom()
            if (buffered() && tail.before === null) {
              publishHistory()
              return
            }
          } else {
            if (rows === Infinity && (nearby ? nearby.before : !complete())) {
              void openWindow(true)
              return
            }
            rows += rows > 0 ? Math.max(0, pendingUp) : Math.min(0, pendingUp)
            if (seeking) {pendingUp = rows; return}
            if (rows > 0 && !nearby && !complete()) {
              if (buffered() && tail.before === null) publishHistory()
              if (!complete()) {
                nearby = beginWindow()
                nearby.copyFrom(tail)
                if (nearby.size < HISTORY_WINDOW_PAGES) tailReader = nearby
                appended = liveEvents.slice()
                const {rows: loaded} = measureNearby(nearby)
                lastTotal = loaded.length
                transcript.place(loaded, transcript.bodyRows, Math.max(0, lastTotal - transcript.bodyRows - transcript.offset))
              }
            }
            const more = nearby && (rows > 0 ? nearby.before : nearby.after)
            const distance = rows > 0 ? transcript.top : transcript.offset
            if (more && Math.abs(rows) > distance) {
              pendingUp = rows
              if (distance && Math.abs(rows) > transcript.bodyRows) draw(transcript.top)
              void extendNearby()
              return
            }
            pendingUp = 0
            const was = transcript.top
            transcript.scrollBy(rows)
            moveBar(was, transcript.top)
            draw(transcript.top)
            if (nearby) void extendNearby()
            return
          }
          draw()
        }

        const measureBody = () => chatBody(viewport, state.activeStatus || palette.open ? editor : null, state.activity)
        const draw = top => {
          if (lifetime.aborted) return
          if (historyReady && !nearby && !seeking) void loadOlder(lifetime, viewport)
          const size = width()
          const resized = size !== lastWidth
          if (resized) {transcript.clearSelection(); lastWidth = size}
          const headRows = () => layout(size, state.version + toggleVersion, !complete(), false).rows
          const changed = measuredPages !== projectedPages
          const body = measureBody()
          if (seeking && (!nearby || !metadataReady)) return
          if (!nearby && !historyReady && !pending.length) return
          const allRows = nearby ? nearby.layout(size, toggleVersion, nearby.before, nearby.after).rows : headRows()
          if (seeking) {
            top ??= bookmark ? rowAt(allRows, bookmark) : 0
            seeking = false
          }
          if (!geometry && !nearby && !pending.length && !complete() && !pageError && allRows.length < body.available + pendingUp) {
            if (buffered()) publishHistory()
            return
          }
          const growth = allRows.length - lastTotal
          if ((resized || changed && !nearby) && bookmark && top === undefined && transcript.offset) {
            const at = rowAt(allRows, bookmark)
            if (at >= 0) top = at
          }
          if (changed && !nearby) transcript.notePrepended(growth)
          measuredPages = projectedPages
          if (pendingUp && allRows.length && geometry) {
            const base = top ?? transcript.top + (changed && !nearby ? Math.max(0, growth) : 0)
            const step = Math.max(base - Math.max(0, allRows.length - transcript.bodyRows), Math.min(pendingUp, base))
            const more = nearby && (pendingUp > 0 ? nearby.before : nearby.after)
            top = base
            if (!more || step === pendingUp || Math.abs(pendingUp) > transcript.bodyRows) {
              top -= step
              pendingUp = more ? pendingUp - step : 0
              moveBar(base, top, Math.max(0, allRows.length - transcript.bodyRows))
            }
          }
          const initialOffset = !geometry && !seeking && !bookmark ? pendingUp : 0
          if (initialOffset || !nearby && complete()) pendingUp = 0
          lastTotal = allRows.length
          const model = (configuration?.model ?? modelView?.model)?.model
          const effort = configuration?.config?.effort ?? (configuration?.model ? undefined : modelView?.config?.effort) ?? 'default'
          const badge = model ? sanitizeLine(model + ' [' + effort + ']')
            : agent === 'berry.shell' && (modelView?.error ?? (modelView?.configured ? 'Runtime default' : modelView ? 'No model configured' : 'Loading model…'))
          const tokens = formatTokenUsage(usage)
          const status = [badge, tokens, workspace].filter(Boolean).join(' · ')
          geometry = drawChat(sdk, viewport, transcript, allRows,
            body, status, state.turnStartedAt, draftSelection, palette, {top, bar, initialOffset, moreBelow: nearby?.after})
          offsetRestore?.resolve()
          bar = geometry.scrollbar
          const row = allRows[transcript.top]
          bookmark = bar && row?.position ? {position: row.position, line: row.line, top: bar.scrollOffset, total: bar.contentHeight} : undefined
        }

        function measureNearby(window) {
          const transcript = createTranscript(sdk, {turnManaged: state.turnManaged})
          transcript.replay(primaryCall(), window.entries(), window.after ? [] : appended, window.after ? undefined : finalOutcome)
          window.layout = historyLayout(sdk, transcript, folds)
          return window.layout(width(), toggleVersion, window.before, window.after)
        }

        async function extendNearby() {
          const window = nearby
          const signal = window.signal
          if (extending === signal) return
          extending = signal
          try {
            while (window === nearby && !signal.aborted) {
              const older = direction > 0
              const distance = older ? transcript.top : transcript.offset
              if (!(older ? window.before : window.after) || !pendingUp && distance >= reserve()) break
              const {before, after} = window
              if (!await window.extend(older, signal) || window !== nearby || signal.aborted) break
              if (window === tailReader && window.size >= HISTORY_WINDOW_PAGES) retainVisited()
              if (window.size >= HISTORY_WINDOW_PAGES) {
                const previous = window.layout(width(), toggleVersion, before, after).rows
                const edge = transcript.top + (older ? transcript.bodyRows - 1 : 0)
                let guard = edge + (older ? reserve() : -reserve())
                while (previous[guard] && previous[guard].position === previous[edge]?.position) guard += older ? 1 : -1
                window.trim(older, previous[guard]?.position)
              }
              if (window.after) appended = []
              const {rows} = measureNearby(window)
              // A prepend leaves the other end fixed even when a completed reply acquires
              // its first stream position. Only eviction at the other end requires a source anchor.
              const at = older && after === window.after ? Math.max(0, transcript.top + rows.length - lastTotal)
                : bookmark ? rowAt(rows, bookmark) : -1
              if (at >= 0) transcript.notePrepended(at - transcript.top)
              draw(at >= 0 ? at : undefined)
            }
          } catch (error) {
            if (!signal.aborted) control.notice(sanitizeLine(error.message))
          } finally {if (extending === signal) extending = undefined}
        }

        async function openWindow(beginning) {
          const window = beginWindow()
          seeking = true
          if (beginning) {
            nearby = bookmark = undefined
            pendingUp = 0
            bar = {contentHeight: Math.max(lastTotal, bar?.contentHeight ?? 0, viewport.rows + 1), scrollOffset: 0}
          }
          const anchor = bookmark
          appended = []
          try {
            await window.open(anchor?.position, window.signal, beginning)
            while (!window.signal.aborted) {
              const {rows, leading, trailing} = measureNearby(window)
              const at = anchor ? rowAt(rows, anchor) : 0
              const older = anchor && at < 0 && leading === anchor.position && window.before
              const body = measureBody()
              if (older) await window.extend(true, window.signal)
              else if (window.after && (at >= 0 ? rows.length - at < body.available : trailing === anchor?.position)) {
                await window.extend(false, window.signal)
              } else {
                if (at >= 0) nearby = window
                else {seeking = false; bookmark = bar = undefined}
                draw(at >= 0 ? at : undefined)
                if (pendingUp && nearby) void extendNearby()
                return
              }
            }
          } catch {
            if (window.signal.aborted) return
            seeking = false
            nearby = bookmark = bar = undefined
            draw()
          }
        }

        const palette = composerMenu(sdk, editor, {factory, control, api, admittedId, signal: lifetime,
          configure: (cfg, detail) => {applyConfiguration(cfg, lifetime); options.onConfigured?.(cfg, detail); notify()}, send, draw, saved: saved?.picker})
        const streamTask = manualStart ? null : start(factory, lifetime, viewport)
        palette.restore()
        listeners.set(draw, {
          offsetRestored: offsetRestore?.promise,
          needsPages: prefetch => !seeking && !nearby && (!geometry || prefetch && tail.size < HISTORY_WINDOW_PAGES && lastTotal < transcript.bodyRows + reserve()),
        })
        if (seeking) void openWindow(false)
        const unresize = viewport.onResize(() => {draftSelection.clearSelection(); draw()})
        function flushMotion() {
          const rows = motion
          motion = 0
          if (rows && !lifetime.aborted) scroll(rows)
        }
        function scrollRows(event) {
          if (event.type === 'mouse') return -sdk.wheelRows(event.action)
          if (event.key === 'pageup' || event.key === 'shift+pageup' || event.key === 'scroll+up') return transcript.bodyRows
          if (event.key === 'pagedown' || event.key === 'shift+pagedown' || event.key === 'scroll+down') return -transcript.bodyRows
          if (!state.activeStatus && event.key === 'up') return 1
          if (!state.activeStatus && event.key === 'down') return -1
          return 0
        }
        const unlisten = viewport.listen(event => {
          if (event.type === 'eof') {stop.abort(); return}
          if (event.key === 'ctrl+c' && copySelection(selection, viewport, control)) {draw(); return}
          if ((event.key === 'escape' || event.key === 'ctrl+c') && canInterrupt()) {
            const turn = state.turnStartedAt
            interruptedTurn = turn
            void api.stopCurrentChildCall(sessionId, undefined, AbortSignal.timeout(5000)).catch(error => {
              if (interruptedTurn === turn) interruptedTurn = null
              control.notice(sanitizeLine(error.message))
            })
            return
          }
          if (palette.input(event)) {draw(); return}
          const rows = scrollRows(event)
          if (rows) {
            if (motion * rows < 0) flushMotion()
            if (!motion) queueMicrotask(flushMotion)
            motion += rows
            return
          }
          flushMotion()
          if (event.type === 'text' && (state.activeStatus || palette.open || event.text.startsWith('/'))) {
            draftSelection.clearSelection(); editor.insert(event.text); draw(); return
          }
          if (event.type === 'mouse') {
            const jump = geometry?.jump
            if (event.action === 'down' && jump && event.row === jump.row && event.col > jump.left && event.col <= jump.left + jump.width) {
              scroll(-Infinity)
              return
            }
            if (event.action === 'down') {
              const inDraft = geometry?.draftHeight && event.row >= geometry.draftRow && event.row < geometry.draftRow + geometry.draftHeight
              const target = inDraft ? draftSelection : transcript
              if (selection !== target) selection.clearSelection()
              selection = target
            }
            const toggled = selection === draftSelection
              ? selectMouse(selection, viewport, event, geometry.draftRow, geometry.draftCol)
              : selectMouse(selection, viewport, event)
            if (toggled?.terminalId) {
              control.openPanel('terminal', toggled.terminalId)
            } else if (toggled !== undefined) {
              if (!folds.delete(toggled)) folds.add(toggled)
              toggleVersion++
              draw(transcript.top)
            } else draw()
            return
          }
          if (event.type === 'key') {
            if (event.key === 'ctrl+c') {
              if (state.activeStatus && editor.draft) {editor.clear(); draw(); return}
              control.notice('Use /quit or Alt+Q to quit')
              return
            }
            if (event.key === 'ctrl+d') return
            if (event.key === 'ctrl+home') {scroll(Infinity); return}
            if (event.key === 'ctrl+end' || (event.key === 'end' && (!state.activeStatus || !editor.draft) && transcript.offset > 0)) {
              scroll(-Infinity); return
            }
            if (!state.activeStatus && !palette.open) return
            draftSelection.clearSelection()
            if (event.key === 'enter') {
              const draft = editor.draft
              editor.submit()
              const delivery = send(draft)
              scroll(-Infinity)
              void delivery.catch(() => {
                if (lifetime.aborted) return
                if (!editor.draft) editor.insert(draft)
                draw()
              })
              return
            }
            if (event.key === 'up') editor.historyPrev()
            else if (event.key === 'down') editor.historyNext()
            else editor.edit(event.key)
            draw()
          }
        }, {captureEscape: () => canInterrupt() || palette.open})

        try {
          draw()
          await new Promise(resolve => {
            if (lifetime.aborted) {resolve(); return}
            lifetime.addEventListener('abort', () => resolve(), {once: true})
          })
        } finally {
          offsetRestore?.resolve()
          stop.abort()
          retainVisited()
          if (streamTask) await streamTask.catch(() => {})
          if (activeControl === control) activeControl = null
          listeners.delete(draw)
          unresume?.()
          unresize()
          unlisten()
        }
      },
    }
  }

  return {start, send, surface}
}
