import {callTool, outcomeText, show_document} from './tools.ts'

const help = 'Berry Shell\n\nShell: type / in the composer to choose a command. Use ↑↓ to select, Enter to apply and Esc to go back.'

const ACTIVE_STATUSES = new Set(['ready', 'running', 'waiting', 'waiting-for-input'])

async function resolveSession(raw, ctx) {
  if (raw.startsWith('sha256:') && raw.length === 71) return raw
  const prefix = raw.startsWith('sha256:') ? raw : 'sha256:' + raw
  const {items} = await callTool(ctx.call('session_list', {idPrefix: prefix, limit: 2}))
  if (items.length === 1) return items[0].id
  throw new Error(items.length ? 'Session prefix is ambiguous: ' + raw : 'Session not found: ' + raw)
}

async function stopOthers(ctx) {
  let requested = 0, failed = 0, firstFailure, after
  for (;;) {
    const page = await callTool(ctx.call('session_list', {limit: 100, ...(after && {after})}))
    for (const row of page.items) {
      if (row.id === ctx.sessionId || !ACTIVE_STATUSES.has(row.status)) continue
      try {await callTool(ctx.call('session_stop', {sessionId: row.id})); requested++}
      catch (err) {failed++; firstFailure ??= err.message}
    }
    if (!page.next) break
    after = page.next
  }
  return {requested, failed, ...(firstFailure && {firstFailure})}
}

function excerpt(value, edge, marker = '…') {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length <= edge * 2 ? text : [text.slice(0, edge), marker, text.slice(-edge)].join('\n').toWellFormed()
}

async function watchOutput({sessionId, outcome}, ctx) {
  if (outcome) return outcome.value
  // An interactive turn has no terminal outcome. Only the primary port's
  // latest reply since its last input belongs to this turn.
  const {entries} = await callTool(ctx.call('history_read_entries', {sessionId, order: 'desc', limit: 20}))
  for (const {type, parent, position, content} of entries) {
    if (parent) continue
    if (type === 'io.input') break
    if (type !== 'io.output') continue
    const value = typeof content?.$ref === 'string' && Object.keys(content).length === 1
      ? await callTool(ctx.call('history_read_value', {sessionId, position, ref: content.$ref}))
      : content
    if (value?.event === 'title' || value?.event === 'turn' && value.reply === undefined) continue
    return value
  }
  return 'No reply found in the latest session activity.'
}

/** One-shot request or continuing interactive two-pane shell session. */
export async function main(input, ctx) {
  if (typeof input === 'string' && input.trim()) {
    const trimmed = input.trim()
    return {
      resume: singleDone, state: trimmed,
      wait: {operation: 'call', binding: 'assistant', input: {session: ctx.sessionId, message: trimmed}, io: {input: 'parent', output: 'parent'}},
    }
  }
  return listen({lastCallId: null, messages: [], watches: {}})
}

async function applyTitle(expected, outcome, ctx) {
  const title = outcome.status === 'completed' && outcome.value?.title?.trim()
  if (!title || title === expected) return
  try {
    const result = await callTool(ctx.call('session_rename', {sessionId: ctx.sessionId, title, expected}))
    return result.title
  } catch {}
}

export async function singleDone(step, ctx) {
  if (step.outcome.status !== 'completed') throw step.outcome
  // Only replace the title the runtime derived from this input.
  try {
    const call = await ctx.call('title', {message: excerpt(step.state, 750), current: null})
    await applyTitle(step.state, await call.wait(), ctx)
  } catch {}
  return step.outcome.value
}

async function startTurn(state, ctx, user = true) {
  await ctx.io.write({event: 'turn', phase: 'start', startedAt: Date.now()})
  const message = state.messages.length === 1 ? state.messages[0] : state.messages
  const {previous, ...rest} = state
  if (user) {
    const text = state.messages.flatMap(value => typeof value === 'string' ? [value]
      : Array.isArray(value?.parts) ? value.parts.map(part => part?.text) : [])
      .filter(part => typeof part === 'string' && part.trim()).join('\n')
    if (text) rest.titleInput = {message: excerpt(text, 750)}
  }
  return {
    resume: started, state: {...rest, submitted: [...previous?.messages ?? [], ...state.messages], messages: []},
    wait: {
      operation: 'call.start', binding: 'assistant', input: {session: ctx.sessionId, message, ...(previous && {previous})},
      ...(state.lastCallId && {access: {fork: {call: state.lastCallId}}}),
    },
  }
}

function deliver(state, message, ctx) {
  if (!state.task) return startTurn({...state, messages: [...state.messages, message]}, ctx)
  return {resume: delivered, state: {...state, delivering: message},
    wait: {operation: 'call', binding: 'call_send', input: {call: state.task, value: message}}}
}

export async function delivered(step, ctx) {
  const {delivering, ...state} = step.state
  if (step.outcome.status === 'completed') return listen({...state, submitted: [...state.submitted, delivering]})
  // The assistant sealed its port before this send. The next turn owns the value.
  if (step.outcome.value?.reason === 'PORT_CLOSED') return listen({...state, messages: [...state.messages, delivering]})
  await ctx.io.write({event: 'notice', text: 'Input delivery ' + step.outcome.status + ': ' + outcomeText(step.outcome)})
  return listen(state)
}

export function started(step, ctx) {return startPendingTitle({...step.state, task: step.id}, ctx)}

// Dispatch the assistant before reading metadata for the optional title.
async function startPendingTitle(state, ctx) {
  if (state.titling || !state.titleInput) return listen(state)
  const {titleInput, ...rest} = state
  try {
    const {title} = await callTool(ctx.call('session_read', {sessionId: ctx.sessionId}))
    const input = {...titleInput, current: title ?? null}
    return {resume: titleStarted, state: {...rest, titleInput: input}, wait: {operation: 'call.start', binding: 'title', input}}
  } catch {return listen(rest)}
}

export function titleStarted(step) {
  const {titleInput, ...rest} = step.state
  return listen({...rest, titling: {id: step.id, current: titleInput.current}})
}

export function watchStarted({state: {watch, ...state}, id}) {
  state.watches[id] = watch
  return listen(state)
}

function listen(state) {
  if (!state.read && !state.closed) {
    return {resume: listening, state, wait: {operation: 'call.start', binding: 'io_read', input: {}}}
  }
  return select(state)
}

export function listening(step) {return select({...step.state, read: step.id})}

function select(state) {
  const calls = []
  if (state.read) calls.push({id: state.read})
  if (state.task) calls.push({id: state.task, output: true})
  if (state.titling) calls.push({id: state.titling.id})
  if (!state.task && !state.closed) for (const id in state.watches) calls.push({id})
  if (!calls.length) return null
  return {resume: selected, state, wait: {operation: 'call.wait', calls}}
}

export async function selected(step, ctx) {
  const {state} = step
  if (state.watches[step.id]) {
    const {[step.id]: {label, sessionId}, ...watches} = state.watches
    const next = {...state, watches}
    const {status, value} = step.outcome
    if (status === 'cancelled' || status === 'completed' && value.status === 'cancelled') return listen(next)
    if (status !== 'completed') {
      await ctx.io.write({event: 'notice', text: `Background watch ended for ${label}: ${outcomeText(step.outcome)}`})
      return listen(next)
    }
    const result = value.status
    await ctx.io.write({event: 'notice', text: `${result[0].toUpperCase() + result.slice(1)} · ${label}`})
    try {
      const text = excerpt(await watchOutput(value, ctx), 4000, '… [truncated; use history_read_entries for full output]')
      return startTurn({...next, messages: [`[Background session ${result}: ${sessionId}]\n\n${text}\n\nPresent this result clearly and concisely to the operator.`]}, ctx, false)
    } catch (error) {
      await ctx.io.write({event: 'notice', text: `Cannot read output for ${label}: ${error.message}`})
      return listen(next)
    }
  }
  if (step.id === state.titling?.id) {
    const {titling, ...rest} = state
    if (rest.titleInput) return startPendingTitle(rest, ctx)
    const title = await applyTitle(titling.current, step.outcome, ctx)
    if (title) await ctx.io.write({event: 'title', title})
    return listen(rest)
  }
  if (step.id === state.read) {
    if (step.outcome.status !== 'completed') throw step.outcome
    const {read: _, ...rest} = state
    const input = step.outcome.value
    if (input.done) return (rest.task || rest.titling) ? select({...rest, closed: true}) : null
    const value = input.value
    if (value?.event === 'watch') {
      const {sessionId, label} = value
      if (typeof sessionId !== 'string' || !sessionId || sessionId === ctx.sessionId || typeof label !== 'string') return listen(rest)
      if (Object.values(rest.watches).some(w => w.sessionId === sessionId)) return listen(rest)
      return {resume: watchStarted, state: {...rest, watch: {sessionId, label}},
        wait: {operation: 'call.start', binding: 'session_wait', input: {sessionId, until: 'settled'}}}
    }
    if (typeof value !== 'string') return deliver(rest, value, ctx)
    const text = value.trim()
    if (!text) return listen(rest)
    if (text === '/help' || text === 'help') {
      await ctx.io.write({event: 'notice', text: help})
      return listen(rest)
    }
    if (text.startsWith('/view ')) {
      try {await show_document({path: text.slice(6).trim()}, ctx)}
      catch (err) {await ctx.io.write({event: 'notice', text: err.message || outcomeText(err)})}
      return listen(rest)
    }
    const stop = /^\/stop\s+(\S+)$/.exec(text)
    if (stop) {
      try {
        if (stop[1] === 'all') {
          const res = await stopOthers(ctx)
          await ctx.io.write({event: 'notice', text: 'Stops accepted: ' + res.requested + ', failed: ' + res.failed})
        } else {
          const target = await resolveSession(stop[1], ctx)
          if (target === ctx.sessionId) throw new Error('Cannot stop the active shell session')
          await callTool(ctx.call('session_stop', {sessionId: target}))
          await ctx.io.write({event: 'notice', text: 'Stop requested for ' + stop[1]})
        }
      } catch (err) {await ctx.io.write({event: 'notice', text: err.message || outcomeText(err)})}
      return listen(rest)
    }
    return deliver(rest, text, ctx)
  }

  const {task, submitted, ...next} = state
  const outcome = step.outcome
  if (step.forkable) next.lastCallId = task
  if (outcome.status === 'completed') {
    await ctx.io.write({event: 'turn', phase: 'end',
      ...(outcome.value != null && typeof outcome.value !== 'string' && {reply: JSON.stringify(outcome.value)})})
  } else {
    // History owns the outcome. A fork already carries the accepted input.
    next.previous = {call: task, status: outcome.status, ...(!step.forkable && {messages: submitted})}
    if (outcome.status === 'cancelled') await ctx.io.write({event: 'turn', phase: 'interrupted'})
    else await ctx.io.write({event: 'turn', phase: 'failed', status: outcome.status, error: outcomeText(outcome)})
  }
  if (next.messages.length) return startTurn(next, ctx)
  return listen(next)
}
