import type {Value} from '../../memory/value.ts'
import type {Binding} from '../../linking/binding.ts'
import {compactionConfig, type RuntimeConfig} from '../../config.ts'
import {Budget} from '../../budgets/budget.ts'
import {TokenBudget} from '../../budgets/token-budget.ts'
import type {History, ReadableHistory} from '../../history/history.ts'
import {CommitRefused, frameCustody, type Checkpoint, type Frame, type FrameKey, type Journal} from '../../history/store.ts'
import {Port, portLimits} from '../../io/port.ts'
import {Linkage, type RetainedLinkage} from '../../linking/linkage.ts'
import type {Linker} from '../../linking/linker.ts'
import type {RetainedUse} from './resources.ts'
import {SessionRefused} from '../session-refused.ts'
import type {Executor, ForkState} from '../executor.ts'
import {Contract} from '../../linking/contract.ts'
import {Content} from '../../memory/content.ts'
import type {Outcome} from '../outcome.ts'
import {Permissions} from '../../permissions/permissions.ts'
import {Call, type CallArgument, type CallLimits} from '../call/call.ts'
import {callId, executionAddress, primaryCallId, sequenceOf} from '../call/id.ts'
import {isModelExchangeCall} from '../call/events.ts'
import {callCheckpointBytes, decodeCallFrame, readCallCustody, savedCallOutcome, type CallCustody, type CallRecord} from '../call/record.ts'
import {bindingProjection, ExecutionLineage, localFrameId, projectRecord} from './lineage.ts'
import {branchPosition, collectDehydratedDeps, generationInputEncoding, hydrateGenerationInput, hydratePosition, ownsModelTurns, type BlobLookup, type CallInputEncoding, type CallOutcomeLookup} from '../../models/turn-refs.ts'
import {narrowState, type StateCapability} from '../call/child-access.ts'
import {readContinuation} from '../call/suspension.ts'
import {Thread, savedThread, type ThreadRecord} from '../thread.ts'
import {SessionAuthority} from './authority.ts'
import {validForkOptions, type Access, type SessionOrigin} from '../access.ts'
import type {Scheduler} from '../../scheduler/scheduler.ts'
import {isSessionUsage, type SessionUsage} from './summary.ts'
import {isSessionSlotId, isSessionSlots} from '../call/telemetry.ts'
import type {SavedSlots} from './model-slots.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'

export type SessionLimits = CallLimits & Readonly<{calls: number; receipts: number}>
export function readSessionLimits(limits: SessionLimits, maximum?: SessionLimits): Required<SessionLimits> {
  const {calls, receipts, cleanupMs, valueBytes, io} = limits
  const captured = {calls, receipts, cleanupMs, valueBytes, io: portLimits(io), compaction: compactionConfig(limits.compaction)}
  for (const key of ['calls', 'receipts', 'cleanupMs', 'valueBytes'] as const) {
    if (!Number.isSafeInteger(captured[key]) || captured[key] < 1) throw new Error('Invalid execution limit: ' + key)
    if (maximum && captured[key] > maximum[key]) throw new Error('Unsupported session checkpoint or limits: ' + key + ' exceeds ' + maximum[key])
  }
  for (const key of ['messages', 'bytes'] as const) {
    if (maximum && captured.io[key] > maximum.io[key]) throw new Error('Unsupported session checkpoint or limits: port ' + key + ' exceeds ' + maximum.io[key])
  }
  return Object.freeze(captured)
}

export function admissionLimits(maximum: SessionLimits, config: RuntimeConfig) {
  return readSessionLimits({...maximum, compaction: config.compaction, calls: config.callsPerInput,
    io: {messages: config.portMessages, bytes: config.portBytes ?? maximum.valueBytes}}, maximum)
}

// Calls and ports address immutable payloads in this checkpoint grammar.
export const sessionCheckpointFormat = 'session-checkpoint-v1'
// One atomic recovery transition can change every unfinished call. Settled
// calls stay in History and are read across pages when the session resumes.
const entriesPerCall = 4
export function checkpointCallCapacity(entries: number): number {return Math.floor((entries - 1) / entriesPerCall)}
export function checkpointPorts(valueBytes: number) {
  return {bytes: valueBytes, messages: Port.checkpointMessages(callCheckpointBytes(valueBytes))}
}

// Each stored body must fit the same bound its original encoder used.
export function checkpointLimits(limits: Pick<SessionLimits, 'calls' | 'valueBytes' | 'io'>, workingCalls = limits.calls) {
  const entries = Math.min(Number.MAX_SAFE_INTEGER, Math.max(8, 1 + workingCalls * entriesPerCall))
  return {entries, valueBytes: Math.max(callCheckpointBytes(limits.valueBytes), Port.checkpointBytes(limits.io))}
}
type Saved = SavedSlots & Readonly<{
  format: typeof sessionCheckpointFormat
  origin?: SessionOrigin
  stateRoot?: string
  program?: string
  recording?: Value
  title?: string
  access: Access
  limits: SessionLimits
  linkage: string
  activeLinkage?: string
  usage?: SessionUsage
}>
type SavedPort = Readonly<{ended: boolean; refs: readonly string[]}>
function savedPort({value}: Content): SavedPort {
  if (!isObject(value) || typeof value.ended !== 'boolean' || !Array.isArray(value.refs)) throw new Error('Invalid retained port')
  return value as SavedPort
}

// Single owner of persisted session checkpoint format evolution.
// Historical formats upcast sequentially to the single canonical Saved shape
// before entering runtime domain logic.
const checkpointFormats = [sessionCheckpointFormat] as const
type CheckpointFormat = (typeof checkpointFormats)[number]

function upcastSessionMetadata(raw: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (typeof raw.format !== 'string') throw new Error('Unsupported session checkpoint format')
  const format = raw.format as CheckpointFormat
  switch (format) {
    case sessionCheckpointFormat:
      return raw
    default: {
      const unsupported: never = format
      throw new Error(`Unsupported session checkpoint format: ${String(unsupported)}`)
    }
  }
}

export function sessionMetadata(raw: unknown): Saved {
  if (!isObject(raw)) throw new Error('Unsupported session checkpoint format')
  const value = upcastSessionMetadata(raw)
  if (value.title !== undefined && typeof value.title !== 'string' || !value.limits || typeof value.linkage !== 'string'
    || value.program !== undefined && (value.origin === undefined || typeof value.program !== 'string')
    || value.activeLinkage !== undefined && typeof value.activeLinkage !== 'string'
    || value.primarySlot !== undefined && !isSessionSlotId(value.primarySlot)
    || !hasKeys(value.access, ['deadline', 'permissions'], ['scope', 'creator', 'sendTo', 'weight', 'manageSessions']))
    throw new Error('Unsupported session checkpoint or limits')
  if (value.origin !== undefined) {
    const origin = value.origin
    if (!isObject(origin) || !hasKeys(origin, ['session', 'call', 'position', 'revision', 'mode'], ['allowEffects'])
      || typeof origin.session !== 'string' || typeof origin.call !== 'string' || executionAddress(origin.call)?.kind !== 'call'
      || !Number.isSafeInteger(origin.revision) || Number(origin.revision) < 1
      || !validForkOptions(origin)
      || typeof value.stateRoot !== 'string' || !value.stateRoot) throw new Error('Invalid session origin')
  } else if (value.stateRoot !== undefined) throw new Error('Unexpected shared State root')
  if (value.slotConfigs !== undefined) {
    if (!isObject(value.slotConfigs)) throw new Error('Unsupported session checkpoint or limits')
    for (const [k, v] of Object.entries(value.slotConfigs)) {
      if (!isSessionSlotId(k) || !isObject(v)) throw new Error('Unsupported session checkpoint or limits')
    }
  }
  if (value.slots !== undefined && !isSessionSlots(value.slots) || value.usage !== undefined && !isSessionUsage(value.usage)) {
    throw new Error('Unsupported session checkpoint or limits')
  }
  return value as Saved
}

function needsRelease(call: CallCustody) {
  return call.phase !== 'ready' && call.retainsResource
}

// Only dispatched resource owners need their original operands for teardown.
// Neither the agent nor a saved continuation participates in this lookup.
export async function readRetainedUses(id: string, metadata: Content, frames: readonly Frame[], history: History,
  linker: Linker, signal: AbortSignal): Promise<RetainedUse[]> {
  const journal = {kind: 'session' as const, id}
  const root = isObject(metadata.value) && metadata.value.linkage
  const graphs = new Map<string, RetainedLinkage>()
  const uses: {call: CallCustody; release: NonNullable<Executor['releaseRetained']>}[] = []
  const refs: string[] = []
  for (const frame of frames) {
    const call = readCallCustody(frame.id, frame.content)
    if (!needsRelease(call)) continue
    const graphId = call.linkage ?? root
    if (typeof graphId !== 'string') throw new Error('Missing admitted resource linkage')
    let graph = graphs.get(graphId)
    if (!graph) {
      const content = await history.contentByRef(journal, [graphId], signal)
      graph = Linkage.decode(content.get(graphId)!, history.limits.valueBytes)
      graphs.set(graphId, graph)
    }
    const original = graph.bindings.get(call.binding)
    if (!original) throw new Error('Missing admitted binding: ' + call.binding)
    const release = linker.retainedRelease(original)
    if (!release) throw new SessionRefused('The original resource owner for ' + call.binding
      + ' is unavailable. Saved history is retained until release can be confirmed.', 'SESSION_RELEASE_UNCONFIRMED')
    uses.push({call, release})
    refs.push(call.input)
    if (call.outcome) refs.push(call.outcome.value)
  }
  if (!uses.length) return []
  const values = await history.contentByRef(journal, refs, signal)
  return uses.map(({call, release}) => ({
    releaseRetained: (stop, sessionEnded) => release({id: call.id, sessionId: id, threadId: call.thread,
      input: values.get(call.input)!.value, outcome: savedCallOutcome(call.outcome, values), sessionEnded}, stop),
  }))
}

// Follow only committed cuts, always through the observing journal's grant.
// Single-call replay starts a new execution tree while sharing content and State.
async function* executionLayers(source: string, read: (source: string, at?: number) => Promise<{page: Checkpoint; saved?: Saved}>, at?: number) {
  for (;;) {
    const {page, saved} = await read(source, at)
    yield {page, saved, source}
    const cut = saved?.origin
    if (!cut || cut.mode === 'call') break
    if (cut.revision >= page.revision) throw new Error('Invalid predecessor revision')
    // A selected event may itself be in a shared prefix. Its call identifies
    // the segment that owns the checkpoint, even after its session was deleted.
    source = executionAddress(cut.call)!.session
    at = cut.revision
  }
}

// Public addresses always belong to this session. Keep the original frame
// intact for validation and resolve only the typed projection at the edge.
export async function executionFrames(history: ReadableHistory, journal: Journal, entity: 'thread' | 'call',
  ids: Iterable<string>, signal?: AbortSignal, segment?: {source: string; revision: number}) {
  const owner = segment?.source ?? journal.id
  const found = new Map<string, {frame: Frame; source: string}>()
  const pending = new Set([...ids].filter(key => key.startsWith(owner + '/')))
  if (!pending.size) return found
  const read = async (source: string, at?: number) => {
    const keys: FrameKey[] = [...pending].map(key => ({entity, id: localFrameId(owner, key, source)}))
    const frames: Frame[] = []
    let page: Checkpoint | undefined
    for (let i = 0; i < keys.length; i += history.limits.entries) {
      const group = keys.slice(i, i + history.limits.entries)
      page = await history.checkpoint(journal, group.length, group, signal, at)
      frames.push(...page.frames)
    }
    if (page && frames.length === pending.size) return {page: {...page, frames}}
    const meta = await history.checkpoint(journal, 1, [{entity: 'session', id: source}], signal, at)
    const saved = meta.frames[0] && sessionMetadata(meta.frames[0].content.value)
    return {page: {...meta, frames}, ...(saved && {saved})}
  }
  for await (const {source, page} of executionLayers(owner, read, segment?.revision)) {
    for (const frame of page.frames) {
      const key = localFrameId(source, frame.id, owner)
      if (pending.delete(key)) found.set(key, {frame, source})
    }
    if (!pending.size) break
  }
  return found
}

export async function publishedRecipient(history: History, id: string, thread: string, signal?: AbortSignal) {
  const saved = (await executionFrames(history, {kind: 'session', id}, 'thread', [thread], signal)).get(thread)
  return localFrameId(saved?.source ?? id, Thread.input(saved && savedThread(saved.frame.content)), id)
}

// A layer owns only changed frames. Resolve newest first so a replaced
// record never supplies authority or dependencies to a descendant.
async function readLayers(history: History, journal: Journal, id: string, head: Checkpoint, saved: Saved, signal: AbortSignal) {
  const calls = new Map<string, {record: CallRecord; original?: string}>()
  const ports = new Map<string, Frame>()
  const threads = new Map<string, ThreadRecord>()
  const segments: {source: string; calls: number; threads: number}[] = []
  const read = async (source: string, at?: number) => {
    if (at === undefined) return {page: head, saved}
    const page = await history.checkpoint(journal, 'complete', undefined, signal, at)
    return {page, saved: sessionMetadata(page.frames.find(f => f.entity === 'session' && f.id === source)?.content.value)}
  }
  for await (const {page, source, saved: owner} of executionLayers(id, read)) {
    let count = 0, roots = 0
    for (const frame of page.frames) {
      if (frame.entity === 'session') continue
      const key = localFrameId(source, frame.id, id)
      if (frame.entity === 'call') {
        count = Math.max(count, sequenceOf(key))
        if (calls.has(key)) continue
        const record = decodeCallFrame(frame, owner!.limits.valueBytes)
        if (source !== id && !record.outcome) throw new Error('Unclaimed active call in predecessor')
        calls.set(key, {record, ...(source !== id && {original: record.linkage ?? owner!.linkage})})
      } else if (frame.entity === 'port') {
        if (!ports.has(key)) ports.set(key, frame.id === key ? frame : {...frame, id: key})
      } else if (frame.entity === 'thread') {
        roots = Math.max(roots, sequenceOf(key))
        if (threads.has(key)) continue
        const value = savedThread(frame.content)
        if (frame.status !== null || frame.deadline !== null) throw new Error('Invalid retained thread')
        threads.set(key, value)
      }
    }
    segments.push({source, calls: count, threads: roots})
  }
  return {calls, ports, threads, lineage: new ExecutionLineage(segments)}
}

// Decode the accepted working set before any acquisition or activation. The
// candidate inspector and recovery see the same call tree, grants and inputs.
export async function readSessionCheckpoint(id: string, checkpoint: Checkpoint, history: History, maximum: SessionLimits, signal: AbortSignal,
  live?: {linker: Linker; scheduler: Scheduler}, scope: Journal = {kind: 'session', id}) {
  if (checkpoint.generation !== 0 && checkpoint.frames.length > history.limits.entries) {
    // Read both catalog owners together so the store can validate its projection
    // even when the primary call and session metadata fell on different pages.
    const owners = await history.checkpoint(scope, 2, [{entity: 'call', id: primaryCallId(id)}, {entity: 'session', id}], signal)
    if (owners.revision !== checkpoint.revision || owners.generation !== checkpoint.generation) throw new CommitRefused('Checkpoint changed during recovery')
  }
  const frames = Map.groupBy(checkpoint.frames, frame => frame.entity)
  const sessions = frames.get('session'), metadata = sessions?.[0]
  if (sessions?.length !== 1 || !metadata || metadata.id !== id || !['owned', 'suspended', 'released'].includes(metadata.status ?? '')
    || (metadata.status === 'suspended' ? !Number.isSafeInteger(metadata.deadline) : metadata.deadline !== null))
    throw new Error('Invalid session checkpoint')
  const saved = sessionMetadata(metadata.content.value)
  frameCustody(metadata)
  const limits = readSessionLimits(saved.limits, maximum)
  const rootBudget = new Budget(limits.calls), rootTokenBudget = new TokenBudget(), authority = new SessionAuthority(saved.access, limits.valueBytes)
  const stateRoot = saved.stateRoot ?? id
  const rootState: StateCapability = Object.freeze({namespace: stateRoot, writable: true})
  const linkageRefs = new Set([saved.linkage, ...(saved.activeLinkage ? [saved.activeLinkage] : [])])
  const layers = await readLayers(history, scope, id, checkpoint, saved, signal)
  const {lineage} = layers
  const move = lineage.destination(id)
  const past = new Map<string, string>()
  const records = Array.from({length: layers.calls.size}, (_, index) => {
    const key = callId(id, index + 1)
    const result = layers.calls.get(key)
    if (!result) throw new Error('Missing retained Call')
    if (result.original) past.set(key, result.original)
    else if (result.record.linkage) linkageRefs.add(result.record.linkage)
    return result.record
  })
  if (!records.length) throw new Error('Invalid retained call count')
  if (metadata.status === 'released' && !records[0]!.outcome) throw new Error('Released session has no retained outcome')
  const portStates = [...layers.ports.values()].map(frame => ({frame, state: savedPort(frame.content)}))
  const refsByCall = records.flatMap(r => [r.input, r.suspension?.continuation, r.callerPosition, r.snapshot, r.fork, r.outcome?.value, r.evidence?.value].filter(v => v !== undefined))
  const locations = [...(saved.program ? [saved.program] : []), ...linkageRefs, ...past.values(), ...refsByCall, ...portStates.flatMap(({state}) => state.refs)]
  const content = await history.contentByRef(scope, locations, signal)
  const graphs = new Map<string, RetainedLinkage>(), contractRefs = new Map<string, string>()
  for (const ref of linkageRefs) {
    const graph = Linkage.decode(content.get(ref)!, limits.valueBytes)
    graphs.set(ref, graph)
    for (const binding of graph.bindings.values()) contractRefs.set(binding.contract.$ref, binding.id)
  }
  const retained = graphs.get(saved.linkage)!
  const projection = bindingProjection(retained)
  for (const [id, original] of past) {
    const index = sequenceOf(id) - 1
    const graph = Linkage.decode(content.get(original)!, limits.valueBytes)
    const record = records[index]!
    const parent = record.issuer ?? record.parent
    const owner = parent && records[sequenceOf(parent) - 1]
    if (!owner) throw new Error('Missing inherited call owner')
    const inherited = projectRecord(record, projection(graph), move, authority.permissions.bindings, owner.deadline, time => time)
    if (inherited.id !== id) throw new Error('Invalid inherited call address')
    records[index] = inherited
  }
  const contracts = new Map<string, Contract>()
  // Read every admitted contract, but compile only those not already bound by content.
  for (const [ref, value] of await read(contractRefs.keys())) {
    const bound = live?.linker.contract(contractRefs.get(ref)!)
    contracts.set(ref, bound?.content.ref === ref && value.bytes <= limits.valueBytes ? bound : Contract.restore(value, limits.valueBytes))
  }
  // Only an admitted model exchange owns compact input references. Other arguments are opaque.
  // Explicit inputEncoding on the Call frame is authoritative; pre-encoding v1 frames fall back once to exchange detection.
  const sources = new Map<string, {graph: RetainedLinkage; contract: Contract; imports: Readonly<Record<string, string>>
    exchange: boolean; inputEncoding: CallInputEncoding | undefined; input: Content; outcome: Outcome | null}>()
  const pending = new Set<Binding['definition']>()
  const resources = new Set<Binding['definition']>()
  const dependencies = new Set<string>()
  for (const record of records) {
    const parent = record.parent === null ? undefined : sources.get(record.parent)
    const graph = record.linkage ? graphs.get(record.linkage)! : parent?.graph ?? retained
    const binding = graph.bindings.get(record.binding), input = content.get(record.input)
    if (!binding || !input) throw new Error('Exact retained binding or input is unavailable')
    // Fork reconstruction invokes the original selector even for a settled call.
    // Resource custody can outlive execution independently.
    if (!record.outcome || record.release !== 'released' || record.fork) pending.add(binding)
    if (needsRelease(record)) resources.add(binding)
    const contract = contracts.get(binding.contract.$ref)!
    const detected = isModelExchangeCall({contract: contract.definition, parentImports: parent?.imports, bindingId: binding.id,
      isTool: !!record.tool, isInternal: !!record.internal})
    const inputEncoding = record.inputEncoding ?? (detected ? generationInputEncoding : undefined)
    const exchange = detected || inputEncoding === generationInputEncoding
    sources.set(record.id, {graph, contract, imports: binding.imports, exchange, inputEncoding, input, outcome: savedCallOutcome(record.outcome, content)})
    if (inputEncoding === generationInputEncoding) collectDehydratedDeps(input.value, dependencies)
    if (record.callerPosition && ownsModelTurns(parent?.imports)) collectDehydratedDeps(content.get(record.callerPosition)!.value, dependencies)
    if (ownsModelTurns(binding.imports)) for (const ref of [record.suspension?.continuation, record.snapshot, record.fork]) {
      if (ref) collectDehydratedDeps(content.get(ref)!.value, dependencies)
    }
  }
  for (const ref of dependencies) if (content.has(ref)) dependencies.delete(ref)
  if (dependencies.size) for (const [ref, item] of await history.contentByRef(scope, dependencies, signal)) content.set(ref, item)
  const blobLookup: BlobLookup = ref => content.get(ref)
  const outcomeLookup: CallOutcomeLookup = call => sources.get(move(call))?.outcome ?? null
  const positions = new Map<string, Content>()
  const position = (ref: string, owner: Readonly<Record<string, string>> | undefined, portable: boolean) => {
    const item = content.get(ref)!
    if (!ownsModelTurns(owner)) return item
    const cacheKey = portable ? 'portable/' + ref : ref
    let saved = positions.get(cacheKey)
    if (!saved) {
      const hydrated = hydratePosition(item.value, blobLookup, outcomeLookup)
      const value = past.size ? branchPosition(hydrated, move, portable) : hydrated
      saved = value === item.value ? item : new Content(value, limits.valueBytes)
      positions.set(cacheKey, saved)
    }
    return saved
  }
  const calls = new Map<string, {input: CallArgument; record: CallRecord<Content, Outcome>; permissions: Permissions; budget: Budget; tokenBudget: TokenBudget; stateCapability: StateCapability; graph: RetainedLinkage; exchange: boolean}>()
  const primaryThread = Thread.primaryId(id)
  const inputs = new Map([[0, rootBudget]])
  function inputBudget(revision = 0) {
    let input = inputs.get(revision)
    if (!input) {
      if (revision > checkpoint.revision || authority.value.creator !== undefined) throw new Error('Invalid retained external input revision')
      input = rootBudget.nextInput(revision)
      inputs.set(revision, input)
    }
    return input
  }
  for (const record of records) {
    const pause = live?.scheduler.yieldAfter(calls.size, signal)
    if (pause) await pause
    const parent = record.parent === null ? undefined : calls.get(record.parent)
    const issuer = record.issuer === undefined ? parent : calls.get(record.issuer)
    if (record.issuer !== undefined && (!issuer || !parent || issuer.record.parent !== parent.record.id
      || issuer.record.binding !== 'thread_spawn')) throw new Error('Invalid retained thread admission')
    if ((record.parent !== null && !parent) || (!parent && (calls.size !== 0 || record.thread !== primaryThread || record.binding !== retained.root))
      || record.deadline > (issuer?.record.deadline ?? authority.value.deadline)) throw new Error('Invalid retained Call ownership')
    const inherited = parent?.graph ?? retained
    const {graph, contract, imports, outcome, exchange, inputEncoding, input: rawInput} = sources.get(record.id)!
    if (rawInput.bytes > limits.valueBytes) throw new Error('Retained call input exceeds byte limit')
    const original = past.get(record.id)
    const portable = !!original && original !== retained.content.ref
    const hydrated = inputEncoding === generationInputEncoding ? hydrateGenerationInput(rawInput.value, blobLookup, outcomeLookup) : rawInput.value
    const value = original && exchange ? branchPosition(hydrated, move, portable) : hydrated
    if (contract.input(value) !== value) throw new Error('Invalid retained call argument')
    // Settled model calls share their validated turns. Only a reader of a
    // particular argument needs a separate immutable copy and content hash.
    const input = !exchange ? rawInput
      : outcome && record.release === 'released' ? {value} : new Content(value, limits.valueBytes)
    const evidence = savedCallOutcome(record.evidence, content)
    Call.checkOutcome(outcome, contract)
    Call.checkOutcome(evidence, contract)
    let delegated = (issuer?.permissions ?? authority.permissions)
      .delegate(record.access.permissions, limits.valueBytes)
      .without(record.access.deny, limits.valueBytes)
    if (graph !== inherited) {
      for (const id of graph.bindings.keys()) {
        if (!inherited.bindings.has(id)) authority.permissions.check(id)
      }
      const added = [...graph.bindings.keys()].filter(id => !inherited.bindings.has(id) && !delegated.bindings.includes(id))
      if (added.length) delegated = new Permissions([...delegated.bindings, ...added], limits.valueBytes)
    }
    delegated.check(record.binding)
    const allowance = (issuer?.budget ?? rootBudget).forInput(inputBudget(record.admissionInput))
    const budget = allowance.delegate(record.access.calls)
    budget.consume(1 + (record.delegatedCalls ?? 0))
    const tokenBudget = (issuer?.tokenBudget ?? rootTokenBudget).delegate()
    const stateCapability = narrowState(issuer?.stateCapability ?? rootState, record.access.state)
    const suspension = record.suspension && {wait: record.suspension.wait, continuation: position(record.suspension.continuation, imports, portable)}
    if (suspension) readContinuation(suspension.continuation.value)
    const {callerPosition, snapshot, fork, ...state} = record
    calls.set(record.id, {input, exchange, record: {...state, suspension, outcome, evidence,
      ...(callerPosition && {callerPosition: position(callerPosition, sources.get(record.parent!)?.imports, portable)}),
      ...(snapshot && {snapshot: position(snapshot, imports, portable)}),
      ...(fork && {fork: position(fork, imports, portable)})}, permissions: delegated,
      graph, tokenBudget, stateCapability, budget: record.activeInput === undefined ? budget : budget.forInput(inputBudget(record.activeInput))})
  }
  for (const {record} of calls.values()) {
    const wait = record.suspension?.wait
    if (wait?.operation === 'ready' || wait?.operation === 'call' || wait?.operation === 'call.start' || wait?.operation === 'call.batch' || wait?.operation === 'call.read' || wait?.operation === 'call.wait') {
      for (const item of wait.operation === 'ready' ? wait.choices.filter(choice => 'id' in choice)
        : wait.operation === 'call.wait' ? wait.calls
        : wait.operation === 'call.batch' ? wait.ids.map(id => ({id}))
        : [wait]) {
        const child = calls.get(item.id)?.record
        const owned = child && (child.parent === record.id
          || (wait.operation === 'call.wait' || wait.operation === 'ready')
            && Call.ownsBackground(record.id, child, current => {
              const entry = calls.get(current)?.record
              const fork = entry?.fork?.value as ForkState | undefined
              return fork && entry?.access.fork ? {exact: fork.exact, call: entry.access.fork.call} : undefined
            }))
        if (!owned || ((wait.operation !== 'call' || item.id !== wait.id) && !child.background)) throw new Error('Retained child intent is unavailable')
      }
    }
  }
  const threads = new Map<string, ThreadRecord>()
  for (const [key, record] of layers.threads) {
    const value = {...record, parent: record.parent && move(record.parent), call: move(record.call)}
    if (calls.get(value.call)?.record.thread !== key) throw new Error('Retained thread root is unavailable')
    threads.set(key, value)
  }
  const ports = new Map<string, Port>()
  for (const {frame, state} of portStates) {
    const separator = frame.id.lastIndexOf('/')
    if (!calls.has(frame.id.slice(0, separator)) || !['input', 'output'].includes(frame.id.slice(separator + 1))
      || frame.status !== (state.ended ? 'ended' : 'open')
      || frame.deadline !== null) throw new Error('Invalid retained port')
    ports.set(frame.id, new Port(limits.io, limits.valueBytes, {ended: state.ended, values: state.refs.map(ref => content.get(ref)!)}))
  }
  for (const {record} of calls.values()) {
    const thread = threads.get(record.thread)
    if (!thread || (thread.call === record.id && thread.parent !== (record.parent === null ? null : calls.get(record.parent)!.record.thread)))
      throw new Error('Invalid retained thread ownership')
  }
  for (let i = 1; i <= threads.size; i++) {
    if (!threads.has(Thread.identify(id, i))) throw new Error('Missing retained thread')
  }
  if (threads.get(primaryThread)?.call !== records[0]!.id) throw new Error('Retained primary thread is unavailable')
  // All graphs in this checkpoint share direct journal reads. Reconstructed
  // fields stay keyed by their page reference, so they cannot supply a missing grant.
  async function read(refs: Iterable<string>) {
    signal.throwIfAborted()
    const held = new Map<string, Content>(), missing: string[] = []
    for (const ref of refs) {
      const value = content.get(ref) ?? contracts.get(ref)?.content
      if (value) held.set(ref, value)
      else missing.push(ref)
    }
    if (missing.length) {
      const fetched = await history.contentByRef(scope, missing, signal)
      for (const [ref, value] of fetched) {
        if (graphs.size > 1) content.set(ref, value)
        held.set(ref, value)
      }
    }
    return held
  }
  const activeGraph = saved.activeLinkage ? graphs.get(saved.activeLinkage)! : retained
  const program = saved.program ? content.get(saved.program)! : undefined
  return {limits, retained, activeGraph, program, lineage, recording: saved.recording, title: saved.title, origin: saved.origin,
    ...(saved.slotConfigs && {slotConfigs: saved.slotConfigs}),
    graphs, contents: {contracts, read, pending, resources}, authority, rootBudget, calls, threads, ports}
}
