import {registerHooks} from 'node:module'
import {basename, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {pathToFileURL} from 'node:url'

// Reserve stdout exclusively for Runner Protocol NDJSON frames; redirect user
// console/stdout writes to stderr so authored logs never corrupt protocol frames.
const protocolWrite = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)

// Resolve bare package specifiers from the package's host-materialized
// dependency tree while keeping the unpacked canonical package immutable.
const extraNodeModules = process.env.BERRY_NODE_MODULES
if (extraNodeModules) {
  const fallbackParent = pathToFileURL(resolve(extraNodeModules, '_.mjs')).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {return nextResolve(specifier, context)}
      catch (err) {
        if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:') && !specifier.startsWith('file:')) {
          return nextResolve(specifier, {...context, parentURL: fallbackParent})
        }
        throw err
      }
    },
  })
}

function send(frame) {
  protocolWrite(JSON.stringify(frame) + '\n')
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasKeys(obj, required, optional = []) {
  const allowed = new Set([...required, ...optional])
  const keys = Object.keys(obj)
  return required.every(k => Object.hasOwn(obj, k)) && keys.every(k => allowed.has(k))
}

function resolveExport(mod, exportName, target) {
  const candidate = exportName === 'default' ? mod.default : mod[exportName]
  if (candidate === undefined) throw new Error(`Export "${exportName}" not found in ${target}`)
  const fn = isObject(candidate) && typeof candidate.run === 'function' ? candidate.run.bind(candidate) : candidate
  if (typeof fn !== 'function') throw new Error(`Export "${exportName}" in ${target} is not a callable function or tool object`)
  return {
    fn,
    description: typeof candidate.description === 'string' ? candidate.description : '',
    input: isObject(candidate.input) ? candidate.input : {},
    output: isObject(candidate.output) ? candidate.output : {},
  }
}

const lines = createInterface({input: process.stdin, crlfDelay: Infinity})
const pending = new Map()
let seq = 0
let inFlightRpc = 0
const rpcIdleWaiters = []
let firstLineResolve
const firstLine = new Promise(r => {firstLineResolve = r})

function notifyRpcIdle() {
  if (inFlightRpc === 0 && rpcIdleWaiters.length) {
    for (const resolveIdle of rpcIdleWaiters.splice(0)) resolveIdle()
  }
}

lines.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  let parsed
  try {parsed = JSON.parse(trimmed)}
  catch {return}
  if (firstLineResolve) {
    const r = firstLineResolve
    firstLineResolve = null
    r(parsed)
    return
  }
  const waiter = pending.get(parsed.id)
  if (!waiter) return
  pending.delete(parsed.id)
  inFlightRpc--
  notifyRpcIdle()
  if (parsed.ok) waiter.resolve(parsed.value)
  else waiter.reject(new Error(parsed.error || 'Runtime operation failed'))
})

lines.on('close', () => {
  for (const waiter of pending.values()) waiter.reject(new Error('Runner Protocol stream closed'))
  pending.clear()
  inFlightRpc = 0
  notifyRpcIdle()
})

function rpc(op, fields = {}) {
  const id = ++seq
  inFlightRpc++
  return new Promise((resolvePromise, rejectPromise) => {
    pending.set(id, {resolve: resolvePromise, reject: rejectPromise})
    send({id, op, ...fields})
  })
}

function waitRpcIdle() {
  return inFlightRpc === 0 ? Promise.resolve() : new Promise(r => rpcIdleWaiters.push(r))
}

function makeContext(req, onWait) {
  let opSeq = 0
  const suspend = (wait, readiness = null) => new Promise(resume => onWait({id: opSeq++, wait, readiness, resume}))
  const read = wait => suspend(wait, wait)
  return Object.freeze({
    sessionId: req.sessionId,
    threadId: req.threadId,
    id: req.callId,
    callId: req.callId,
    valueBytes: req.valueBytes,
    ...req.budget,
    continuation: onWait ? null : req.continuation,
    resumption: onWait ? null : req.resumption,
    async call(target, input = null, access) {
      const args = {input, ...(access !== undefined && {access})}
      const id = onWait ? (await suspend({operation: 'call.start', binding: target, ...args})).id
        : (await rpc('call', {target, ...args})).callId
      return Object.freeze({
        id,
        wait: () => onWait ? suspend({operation: 'call.wait', calls: [{id}]}, {operation: 'call.wait', id}) : rpc('call.wait', {callId: id}),
        read: () => onWait ? read({operation: 'call.read', id}) : rpc('call.read', {callId: id}),
      })
    },
    io: Object.freeze({
      read: () => onWait ? read({operation: 'io.read'}) : rpc('io.read'),
      write: async value => {
        if (onWait) await suspend({operation: 'io.write', value})
        else await rpc('io.write', {value})
      },
    }),
    timer: Object.freeze({
      delay: async ms => {
        if (onWait) await suspend({operation: 'timer.delay', ms})
        else await rpc('timer.delay', {ms})
      },
    }),
    operation: Object.freeze({
      list: bindings => rpc('operation.list', bindings ? {bindings} : {}),
    }),
    content: Object.freeze({
      read: ref => rpc('content.read', {ref}),
      resolve: ref => rpc('content.resolve', {ref}),
      retain: value => rpc('content.retain', {value}),
    }),
  })
}

function emitReturn(raw, mod, target) {
  if (isObject(raw) && hasKeys(raw, ['resume', 'wait'], ['state'])) {
    if (typeof raw.resume !== 'function') throw new Error(`Suspension "resume" in ${target} must be an exported function`)
    const name = raw.resume.name
    if (!name || mod[name] !== raw.resume) {
      throw new Error(`Suspension resume handler "${name || '<anonymous>'}" must be a named export of ${target}`)
    }
    send({
      op: 'suspend',
      continuation: {position: name, state: raw.state ?? null},
      wait: raw.wait,
    })
    return
  }
  send({op: 'return', outcome: {status: 'completed', value: raw === undefined ? null : raw}})
}

async function main() {
  const req = await firstLine
  const target = req.exportName === 'default' ? req.file : `${req.file}#${req.exportName}`
  const modUrl = pathToFileURL(resolve(req.rootDir, req.file)).href
  const mod = await import(modUrl)

  if (req.op === 'describe') {
    const operations = req.exports.map(name => {
      const resolved = resolveExport(mod, name, req.file + '#' + name)
      const id = name === 'default' ? basename(req.file).replace(/\.[^.]+$/, '') : name
      return {id, description: resolved.description, input: resolved.input, output: resolved.output}
    })
    send({op: 'describe.result', operations})
    return
  }

  // Named explicit {resume, state, wait} handlers run directly with their step.
  if (req.continuation && req.continuation.position !== '__replay__') {
    const handler = mod[req.continuation.position]
    if (typeof handler !== 'function') throw new Error(`Resume export "${req.continuation.position}" not found in ${target}`)
    const step = Object.freeze({...(req.resumption ?? {}), input: req.input, state: req.continuation.state})
    const raw = await handler(step, makeContext(req))
    emitReturn(raw, mod, target)
    return
  }

  // Ordinary async/await routines run under deterministic kernel-journaled replay:
  // every ctx.call / handle.wait / handle.read / ctx.io.* / ctx.timer.delay
  // suspends cleanly into Control's Journal so sessions survive suspend & restart.
  const {done, selectedReadyOpId} = req.continuation.state
  let replayed = 0
  const waits = new Map()
  let wakeWaitAdded = null
  const onWait = entry => {
    waits.set(entry.id, entry)
    wakeWaitAdded?.()
    wakeWaitAdded = null
  }

  const resolved = resolveExport(mod, req.exportName, target)
  const ctx = makeContext(req, onWait)
  let settled
  const runPromise = Promise.resolve().then(() => resolved.fn(req.input, ctx)).then(
    value => {settled = {value}},
    error => {settled = {error}},
  )

  while (!settled) {
    await new Promise(r => setImmediate(r))
    if (settled) break
    if (inFlightRpc > 0) {await waitRpcIdle(); continue}
    if (replayed < done.length) {
      const index = replayed++
      const record = done[index]
      const {id} = record
      const entry = waits.get(id)
      if (!entry) throw new Error('Routine did not reach the recorded operation')
      waits.delete(id)
      entry.resume('value' in record ? structuredClone(record.value) : await rpc('replay.read', {index}))
      continue
    }
    if (!waits.size) {
      const waitSignal = new Promise(r => {wakeWaitAdded = r})
      await Promise.race([runPromise, waitSignal])
      continue
    }

    // Prioritize concrete actions (call.start / io.write / timer.delay) so
    // Promise.all([ctx.call(...), ...]) admits all children concurrently.
    let chosen
    if (selectedReadyOpId !== undefined) {
      chosen = waits.get(selectedReadyOpId)
      if (!chosen) throw new Error('Routine did not reach the selected operation')
    } else {
      const pendingWaits = [...waits.values()]
      const action = pendingWaits.find(w => w.readiness === null)
      if (action) chosen = action
      else if (pendingWaits.length === 1) chosen = pendingWaits[0]
      else {
        // Multiple concurrent readiness waits (Promise.race): wait via kernel `ready`.
        const seen = new Set()
        const distinct = []
        for (const w of pendingWaits) {
          const key = JSON.stringify(w.readiness)
          if (!seen.has(key)) {seen.add(key); distinct.push(w)}
        }
        if (distinct.length === 1) chosen = distinct[0]
        else {
          send({
            op: 'suspend',
            continuation: {position: '__replay__', state: {readyIds: distinct.map(w => w.id)}},
            wait: {operation: 'ready', choices: distinct.map(w => w.readiness)},
          })
          return
        }
      }
    }

    send({
      op: 'suspend',
      continuation: {position: '__replay__', state: {consuming: chosen.id}},
      wait: chosen.wait,
    })
    return
  }

  if ('error' in settled) throw settled.error
  if (replayed !== done.length) throw new Error('Routine ended before replay completed')
  emitReturn(settled.value, mod, target)
}

main().catch(error => {
  if (isObject(error) && hasKeys(error, ['status', 'value']) && ['failed', 'cancelled', 'deadline', 'unknown'].includes(error.status)) {
    send({op: 'return', outcome: error})
  } else {
    send({op: 'return', outcome: {status: 'failed', value: error instanceof Error ? error.message : String(error)}})
  }
  process.exitCode = 0
}).finally(() => lines.close())
