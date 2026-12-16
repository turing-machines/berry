import type {History} from '../../history/history.ts'
import type {Checkpoint} from '../../history/store.ts'
import {Linkage} from '../../linking/linkage.ts'
import {Content} from '../../memory/content.ts'
import {branchPosition, ownsModelTurns} from '../../models/turn-refs.ts'
import {PermissionDenied} from '../../permissions/permissions.ts'
import {Budget} from '../../budgets/budget.ts'
import {TokenBudget} from '../../budgets/token-budget.ts'
import type {Access, ForkPoint, SessionOrigin} from '../access.ts'
import {narrowState} from '../call/child-access.ts'
import {callId, primaryCallId, sequenceOf} from '../call/id.ts'
import {bindingProjection, ExecutionLineage, projectRecord} from './lineage.ts'
import {decodeCallFrame} from '../call/record.ts'
import {canRetry} from '../call/notices.ts'
import {decodePosition, encodeCursor} from '../history-page.ts'
import {ObservationRefused} from '../observation-refused.ts'
import {SessionRefused} from '../session-refused.ts'
import {Thread} from '../thread.ts'
import {SessionAuthority} from './authority.ts'
import type {readSessionCheckpoint} from './checkpoint.ts'
import {sessionTitle} from './summary.ts'

type WorkingSet = Readonly<Awaited<ReturnType<typeof readSessionCheckpoint>>>
type SavedCall = WorkingSet['calls'] extends Map<string, infer T> ? T : never
export type ForkAdmission = Readonly<{
  point: ForkPoint
  request: Content
  linkage: Linkage
  access: Access
  slotConfigs?: WorkingSet['slotConfigs']
}>
type BranchCut = Readonly<{origin: SessionOrigin; source: string; at: number; checkpoint: Checkpoint}>

// The position selects a public prefix. One transaction can publish several
// events. A private wait can settle a concurrent caller without advancing
// that prefix. Never step over a later event or retry an in-flight effect.
export async function branchCut(history: History, point: ForkPoint, signal: AbortSignal): Promise<BranchCut> {
  const {session: id, position} = point
  const {eventId, revision} = decodePosition({sessionId: id, from: position})
  const journal = {kind: 'session' as const, id}
  if (!eventId || encodeCursor(id, eventId, revision) !== position) throw new ObservationRefused('Invalid event', 'INVALID_POSITION')
  const [event] = (await history.events(journal, {ancestors: true, atEvent: eventId, throughRevision: revision, descending: false, limit: 1}, signal)).events
  if (!event || event.revision !== revision || event.eventId !== eventId)
    throw new ObservationRefused('No accepted event at this revision', 'INVALID_POSITION')
  if (event.acceptedAt === undefined) SessionRefused.fork('No recorded checkpoint at this position.')
  let at = event.acceptedAt, start = revision
  if (point.mode === 'call') {
    const [frame] = (await history.checkpoint(journal, 1, [{entity: 'call', id: event.call}], signal, revision)).frames
    if (!frame) SessionRefused.fork('Call admission is unavailable.')
    const call = decodeCallFrame(frame, history.limits.valueBytes)
    start = call.admittedRevision
    at = call.createdAt
  }
  let checkpoint = await history.checkpoint(journal, 'complete', undefined, signal, start)
  if (point.mode === 'continue') {
    for (;;) {
      let next = checkpoint.revision
      for (const frame of checkpoint.frames) {
        if (frame.entity !== 'call' || frame.status !== 'running') continue
        if (!frame.untilRevision) SessionRefused.fork('A call is still in flight at this position.')
        next = Math.max(next, frame.untilRevision)
      }
      if (next === checkpoint.revision) break
      const later = await history.events(journal, {ancestors: true, afterRevision: checkpoint.revision, throughRevision: next, descending: false, limit: 1}, signal)
      if (later.events.length) SessionRefused.fork('No settled checkpoint before the next event. Repeat just the selected call or choose a different position.')
      checkpoint = await history.checkpoint(journal, 'complete', undefined, signal, next)
    }
  }
  const source = checkpoint.frames.find(frame => frame.entity === 'session')?.id
  if (!source) SessionRefused.fork('The source session has no committed checkpoint at this position.')
  const call = callId(source, sequenceOf(event.call))
  return {origin: {...point, call, revision: checkpoint.revision}, source, at, checkpoint}
}

export function projectBranch(saved: WorkingSet, fork: ForkAdmission, cut: BranchCut, id: string, now: number) {
  const {origin, at} = cut
  const {valueBytes} = saved.limits
  const source = saved.authority.value
  if (!source.scope || source.scope !== fork.access.scope) throw new PermissionDenied('Session is outside the current scope')
  const target = saved.calls.get(origin.call)
  if (!target) SessionRefused.fork('The selected call is missing from this checkpoint.')
  const single = origin.mode === 'call'
  const original = single ? target : saved.calls.get(primaryCallId(cut.source))!
  if (original.record.outcome || original.record.cancellation)
    SessionRefused.fork('This execution has ended. Select an earlier position or repeat the call.')
  const program = fork.linkage
  const root = saved.program ? bindingProjection(program)(Linkage.decode(saved.program, valueBytes)).target(saved.retained.root) : program.root
  const selected = program.select(root, valueBytes)
  const resolve = bindingProjection(selected)
  const pick = resolve(original.graph)
  const bindingId = pick.target(original.record.binding)
  const linkage = single ? selected.select(bindingId, valueBytes) : selected
  const retained = Linkage.decode(linkage.content, valueBytes)
  let limits = saved.limits
  const allowed = pick.restrict(original.permissions.bindings, fork.access.permissions).filter(id => linkage.get(id))
  const authority = new SessionAuthority({scope: source.scope, permissions: allowed,
    deadline: fork.access.deadline, ...(fork.access.weight !== undefined && {weight: fork.access.weight})}, valueBytes)
  authority.permissions.check(bindingId)
  const calls: WorkingSet['calls'] = new Map()
  const threads: WorkingSet['threads'] = new Map()
  const ports: WorkingSet['ports'] = new Map()
  const shift = (deadline: number) => Math.min(Number.MAX_SAFE_INTEGER, now + Math.max(0, deadline - at))

  if (single) {
    const {record, input, stateCapability} = original
    const entry = linkage.resolve(bindingId)
    if (record.phase !== 'ready' || record.suspension || record.access.fork || entry.executor.readsCaller)
      SessionRefused.fork('This call needs its caller. Continue the session from the admission instead.')
    entry.contract.readInput(input.value)
    const call = primaryCallId(id), thread = Thread.primaryId(id)
    const budget = new Budget(Math.min(saved.limits.calls, original.budget.remaining + 1))
    budget.consume()
    limits = {...limits, calls: budget.limit}
    const access = {...(record.access.config && {config: record.access.config}),
      ...(!stateCapability.writable && {state: {readOnly: true as const}})}
    const selected = new Content(input.value, valueBytes)
    calls.set(call, {...original, graph: retained, input: selected, budget, tokenBudget: new TokenBudget(), permissions: authority.permissions,
      stateCapability, record: {
        id: call, thread, parent: null, binding: bindingId, access, background: false, createdAt: now, admittedRevision: origin.revision + 1,
        deadline: Math.min(authority.value.deadline, shift(record.deadline)), input: selected.ref, operands: record.operands,
        phase: 'ready', suspension: null, timerSequence: 0, release: 'pending', cancellation: null,
        error: null, cleanup: null, outcome: null, evidence: null,
      }})
    threads.set(thread, {parent: null, call})
  } else {
    const move = saved.lineage.destination(id)
    for (const [key, value] of saved.threads)
      threads.set(move(key), {...value, call: move(value.call), parent: value.parent && move(value.parent)})
    for (const [key, value] of saved.ports) {
      const last = key.lastIndexOf('/')
      ports.set(move(key.slice(0, last)) + key.slice(last), value)
    }
    for (const item of saved.calls.values()) {
      const {record, graph} = item
      const binding = linkage.resolve(resolve(graph).target(record.binding))
      if (!record.outcome && record.cancellation) SessionRefused.fork('A call is being cancelled at this position.')
      if (!record.outcome && record.suspension && graph.bindings.get(record.binding)!.execution !== binding.definition.execution)
        SessionRefused.fork('The replacement cannot resume the saved continuation.')
      const parent = record.parent && move(record.parent)
      const issuer = record.issuer ? move(record.issuer) : parent
      const owner = issuer === null ? undefined : calls.get(issuer)
      if (issuer !== null && !owner) SessionRefused.fork('Missing call owner.')
      const grant = owner?.permissions ?? authority.permissions
      const deadline = Math.min(owner?.record.deadline ?? authority.value.deadline, shift(record.deadline))
      const rebased = projectRecord(record, resolve(graph), move, grant.bindings, deadline, shift)
      if (rebased.retry && !canRetry(rebased.retry.attempt, rebased.retry.at, deadline, rebased.admissionWaits))
        SessionRefused.fork('A pending retry falls beyond the granted deadline.')
      const permissions = grant.delegate(rebased.access.permissions, valueBytes).without(rebased.access.deny, valueBytes)
      permissions.check(binding.id)
      const stateCapability = narrowState(owner?.stateCapability ?? original.stateCapability, record.access.state)
      const {fork: context, callerPosition, snapshot, suspension} = rebased
      const portable = graph.content.ref !== linkage.content.ref
      const model = ownsModelTurns(binding.imports)
      const position = (content: Content, typed = model) => typed
        ? new Content(branchPosition(content.value, move, portable), valueBytes) : content
      const input = item.exchange ? {value: branchPosition(item.input.value, move, portable)} : item.input
      binding.contract.readInput(input.value)
      if (record.outcome?.status === 'completed') binding.contract.output(record.outcome.value)
      const call: SavedCall['record'] = {
        ...rebased,
        ...(callerPosition && {callerPosition: position(callerPosition, parent !== null && ownsModelTurns(linkage.resolve(calls.get(parent)!.record.binding).imports))}),
        ...(context && {fork: position(context)}),
        ...(snapshot && {snapshot: position(snapshot)}),
        suspension: suspension && {...suspension, continuation: position(suspension.continuation)},
        ...(!record.outcome && {createdAt: now, ...(record.phase === 'ready' && !record.suspension && {admittedRevision: origin.revision + 1})}),
      }
      calls.set(call.id, {...item, graph: retained, input, record: call, permissions, stateCapability})
    }
  }
  // The program descriptor supplies import names for future projections.
  // Only the selected closure can dispatch or read operands in this session.
  return {
    origin, linkage, request: fork.request, limits, retained, activeGraph: retained, calls, threads, ports, authority,
    lineage: single ? new ExecutionLineage() : saved.lineage,
    program: linkage === program ? undefined : program.content,
    title: fork.access.title !== undefined ? sessionTitle(fork.access.title, true) : saved.title,
    slotConfigs: fork.slotConfigs ?? saved.slotConfigs,
  }
}
