import {address, immutable} from '../memory/value.ts'
import {isReference, type Reference} from '../memory/memory.ts'
import {readDocument, retainDocument} from '../memory/document.ts'
import type {ContentReader, ContentWriter} from '../memory/retained.ts'
import {Context, type ContextState, type ContextTurn, type ContextSelection} from './context.ts'

type Exchange = Readonly<{previous: Reference | null; index: number; turn: Reference}>
type Selection = Omit<ContextSelection, 'start' | 'derivation'> & {derivation?: {source: Reference; calls: readonly string[]}}
export type Trajectory = Readonly<{
  head: Reference | null
  // The excluded predecessor. The active window is (base, head], including an
  // unambiguous empty window when base equals head. Neither cursor deletes data.
  base: Reference | null
  length: number
  omitted: number
  portableThrough: number
  selection: Reference
  references: Reference
  reads?: Reference
  originCalls: Reference
  inheritedCalls: Reference
  lastReportedUsage?: NonNullable<ContextState['lastReportedUsage']>
}>
export type TrajectoryView = Readonly<{root: Reference; trajectory: Trajectory; context: ContextState;
  exchanges: ReadonlyMap<number, Readonly<{ref: Reference; turn: ContextTurn}>>}>

export async function readTrajectory(root: Reference, memory: ContentReader, full = false): Promise<TrajectoryView> {
  const trajectory = await memory.get(root.$ref) as Trajectory
  if (!trajectory || !Number.isSafeInteger(trajectory.length) || !Number.isSafeInteger(trajectory.omitted)
    || trajectory.omitted < 0 || trajectory.omitted > trajectory.length
    || !Number.isSafeInteger(trajectory.portableThrough) || trajectory.portableThrough < 0 || trajectory.portableThrough > trajectory.length
    || trajectory.head !== null && !isReference(trajectory.head) || trajectory.base !== null && !isReference(trajectory.base)
    || (trajectory.length === 0) !== (trajectory.head === null) || (trajectory.omitted === 0) !== (trajectory.base === null))
    throw new Error('Invalid retained context trajectory')
  const offset = full ? 0 : trajectory.omitted
  if (trajectory.base && (await memory.get(trajectory.base.$ref) as Exchange).index !== trajectory.omitted)
    throw new Error('Invalid context base position')
  const turns: ContextTurn[] = [], exchanges = new Map<number, {ref: Reference; turn: ContextTurn}>()
  let cursor = trajectory.head, index = trajectory.length
  while (index > offset) {
    if (!cursor) throw new Error('Incomplete retained context trajectory')
    if (index === trajectory.omitted && cursor.$ref !== trajectory.base?.$ref) throw new Error('Context base is outside its captured trajectory')
    const node = await memory.get(cursor.$ref) as Exchange
    if (!node || node.index !== index || !isReference(node.turn)
      || node.previous !== null && !isReference(node.previous)) throw new Error('Invalid retained context exchange')
    const original = await readDocument(node.turn, memory) as ContextTurn
    const turn = index <= trajectory.portableThrough ? {...original, replay: 'portable' as const} : original
    exchanges.set(index, {ref: cursor, turn})
    turns.push(turn)
    cursor = node.previous
    index--
  }
  if ((cursor?.$ref ?? null) !== (full ? null : trajectory.base?.$ref ?? null)) throw new Error('Context base is outside its captured trajectory')
  turns.reverse()
  const {derivation, ...selection} = await readDocument(trajectory.selection, memory) as Selection
  const references = await readDocument(trajectory.references, memory) as readonly Reference[]
  const inheritedCalls = await readDocument(full ? trajectory.originCalls : trajectory.inheritedCalls, memory) as readonly string[]
  const context = new Context({turns, offset, selection: {start: trajectory.omitted, ...selection,
    ...(derivation ? {derivation: {source: derivation.source.$ref, calls: derivation.calls}} : {})},
    ...(trajectory.lastReportedUsage ? {lastReportedUsage: trajectory.lastReportedUsage} : {}),
    references, ...(trajectory.reads ? {reads: await readDocument(trajectory.reads, memory) as NonNullable<ContextState['reads']>} : {}), inheritedCalls}).state
  return {root, trajectory, context, exchanges}
}

export function retainTrajectory(state: ContextState, previous: TrajectoryView | undefined, memory: ContentWriter): Reference {
  const context = new Context(state), saved = previous?.trajectory
  for (const read of context.reads) memory.put(read.value)
  if (context.length < (saved?.length ?? 0)) throw new Error('Completed context exchanges cannot be removed')
  const exchanges = new Map(previous?.exchanges)
  let head = saved?.head ?? null, portableThrough = saved?.portableThrough ?? 0
  for (const [offset, turn] of context.turns.entries()) {
    const index = context.offset + offset + 1
    const prior = exchanges.get(index)
    const {replay, ...original} = turn
    if (replay === 'portable') portableThrough = Math.max(portableThrough, index)
    if (index <= (saved?.length ?? 0)) {
      if (!prior) throw new Error('Context exchange is outside its captured projection')
      const {replay: previousReplay, ...before} = prior.turn
      if (turn !== prior.turn && address(original) !== address(before)) throw new Error('Completed context exchanges are immutable')
      continue
    }
    const ref = memory.put({previous: head, index, turn: retainDocument(original, memory)})
    exchanges.set(index, {ref, turn})
    head = ref
  }
  const start = context.selection.start
  const base = start === 0 ? null : start === saved?.omitted ? saved.base : exchanges.get(start)?.ref
  if (base === undefined) throw new Error('Context selection is outside its captured trajectory')
  const inherited = new Set(context.inheritedCalls)
  for (const turn of context.between(context.offset, start)) {
    for (const notification of turn.notifications ?? []) inherited.delete(notification.id)
    for (const result of turn.results) if (result.outcome.status === 'accepted') inherited.add(result.outcome.content.callId)
  }
  const {start: omitted, derivation, ...selection} = context.selection
  const trajectory: Trajectory = immutable({head, base, length: context.length, omitted, portableThrough,
    selection: retainDocument({...selection, ...(derivation ? {derivation: {source: {$ref: derivation.source}, calls: derivation.calls}} : {})}, memory),
    ...(context.observation.last_reported_usage ? {lastReportedUsage: context.observation.last_reported_usage} : {}),
    ...(context.reads.length ? {reads: retainDocument(context.reads, memory)} : {}),
    references: retainDocument(context.references, memory), originCalls: saved?.originCalls ?? retainDocument(context.inheritedCalls, memory),
    inheritedCalls: retainDocument([...inherited], memory)})
  return memory.put(trajectory)
}
