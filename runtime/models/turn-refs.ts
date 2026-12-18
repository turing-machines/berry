import type {Outcome} from '../control/outcome.ts'
import {Content} from '../memory/content.ts'
import {jsonBytes, type Value} from '../memory/value.ts'
import {modelBindingSlot} from './config.ts'
import type {GenerationInput} from './generation.ts'
import {portableTurn, type Turn} from './turn.ts'
import type {CompletedToolResult, ToolResult} from './tool-result.ts'
import {isObject, sameValue} from '../../utils/object.ts'

// Explicit storage encoding tag for dehydrated generation Call inputs.
// Persisting the encoding on the Call frame decouples blob hydration from
// live domain schema evolution.
export const generationInputEncoding = 'generation-refs-v1' as const
export type CallInputEncoding = typeof generationInputEncoding
export function isCallInputEncoding(value: unknown): value is CallInputEncoding {
  return value === generationInputEncoding
}

// Compact persisted forms for growing model trajectories. Every model response,
// tool outcome, bounded partial preview, instruction body and tool catalog is
// stored ONCE at its owning Call or content-addressed blob instead of copied
// quadratically into every turn and continuation.
type CompactRef =
  | Readonly<{id: string; ref: true; portMessage?: true}>
  | Readonly<{id: string; outcomeRef: string; portMessage?: true}>
type CompactToolResult<T extends ToolResult = ToolResult> = T | CompactRef

const inlineOutcomeBytes = 256

type CompactTurn = Readonly<{
  id: string
  response?: Turn['response']
  stripState?: true
  results: readonly CompactToolResult[]
  notifications: readonly CompactToolResult<CompletedToolResult>[]
  userInput?: readonly Value[]
  correction?: Value
  remainingCalls?: number
  remainingTimeMs?: number
}>

export type CallOutcomeLookup = (id: string) => Outcome | null
export type BlobLookup = (ref: string) => Content | undefined

function isRefResult(value: unknown): value is Readonly<{id: string; ref: true; portMessage?: true}> {
  return isObject(value) && value.ref === true && typeof value.id === 'string'
}

function isOutcomeRefResult(value: unknown): value is Readonly<{id: string; outcomeRef: string; portMessage?: true}> {
  return isObject(value) && typeof value.outcomeRef === 'string' && typeof value.id === 'string'
}

function dehydrateToolResult<T extends ToolResult>(
  result: T,
  callOutcome: CallOutcomeLookup,
  retain: (value: Value) => string,
): CompactToolResult<T> {
  if (result.id !== null && result.outcome !== null) {
    const saved = callOutcome(result.id)
    if (saved && sameValue(result.outcome, saved)) {
      return {id: result.id, ref: true, ...(result.portMessage && {portMessage: true})}
    }
    if (jsonBytes(result.outcome) >= inlineOutcomeBytes) {
      return {id: result.id, outcomeRef: retain(result.outcome), ...(result.portMessage && {portMessage: true})}
    }
  }
  return result
}

function dehydrateTurns(
  turns: readonly Turn[],
  callOutcome: CallOutcomeLookup,
  retain: (value: Value) => string,
): readonly CompactTurn[] {
  return turns.map(turn => {
    const saved = callOutcome(turn.id)
    let omitResponse = false
    let stripState = false
    if (saved?.status === 'completed' && isObject(saved.value)) {
      if (sameValue(turn.response, saved.value)) {
        omitResponse = true
      } else if (turn.response.state === null && sameValue(turn.response, {...saved.value, state: null})) {
        omitResponse = true
        stripState = true
      }
    }
    const {id, response, results, notifications, ...rest} = turn
    return {
      id,
      ...(omitResponse ? (stripState ? {stripState: true as const} : {}) : {response}),
      results: results.map(result => dehydrateToolResult(result, callOutcome, retain)),
      notifications: notifications.map(item => dehydrateToolResult(item, callOutcome, retain)),
      ...rest,
    }
  })
}

export function dehydrateGenerationInput(
  input: GenerationInput,
  callOutcome: CallOutcomeLookup,
  retain: (value: Value) => string,
): Value {
  const {instructions, tools, ...rest} = input
  return dehydratePosition({
    ...rest,
    ...(Buffer.byteLength(instructions) >= 1024 ? {instructionsRef: retain(instructions)} : {instructions}),
    ...(tools.length ? {toolsRef: retain(tools)} : {tools}),
  }, callOutcome, retain)
}

// A routine owns its continuation and snapshots. A child's caller position belongs to the parent.
export function ownsModelTurns(imports: Readonly<Record<string, string>> | undefined): boolean {
  return !!imports?.[modelBindingSlot]
}

function turnState(value: Record<string, Value>) {
  const state = value.state ?? value.snapshot ?? value
  return isObject(state) && Array.isArray(state.turns) ? state as Record<string, Value> : undefined
}

function mapPosition(value: Value, map: (state: Record<string, Value>) => Value): Value {
  if (!isObject(value)) return value
  const state = turnState(value)
  if (!state) return value
  if (state === value) return map(state)
  return {...value, [state === value.state ? 'state' : 'snapshot']: map(state)}
}

// Only runtime addresses move. Tool arguments, provider-issued IDs, messages
// and arbitrary user values can contain identical strings and stay verbatim.
export function branchPosition(value: Value, call: (id: string) => string, portable: boolean): Value {
  const result = <T extends {id: string | null}>(item: T) => item.id === null ? item : {...item, id: call(item.id)}
  const branchCursor = (raw: Value): Value => {
    if (!isObject(raw) || !isObject(raw.fragment) || !isObject(raw.fragment.previous) || typeof raw.fragment.previous.source !== 'string') return raw
    return {...raw, fragment: {...raw.fragment, previous: {...raw.fragment.previous, source: call(raw.fragment.previous.source)}}}
  }
  return mapPosition(value, state => {
    const turns = (state.turns as readonly Turn[]).map(turn => ({
      ...(portable ? portableTurn(turn) : turn), id: call(turn.id), results: turn.results.map(result), notifications: turn.notifications.map(result),
    }))
    const epoch = state.epoch
    const background = state.background
    return {...state, turns,
      ...(portable && {portable: turns.length}),
      ...(Array.isArray(state.notifications) && {notifications: (state.notifications as readonly CompletedToolResult[]).map(result)}),
      ...(isObject(state.cursor) && {cursor: branchCursor(state.cursor)}),
      ...(isObject(background) && typeof background.call === 'string' && typeof background.through === 'string' && {background: {
        ...background,
        call: call(background.call),
        through: call(background.through),
        ...(isObject(background.cursor) && {cursor: branchCursor(background.cursor)}),
      }}),
      ...(isObject(epoch) && Array.isArray(epoch.pending) && {epoch: {...epoch,
        ...(typeof epoch.source === 'string' && {source: call(epoch.source)}),
        ...(typeof epoch.through === 'string' && {through: call(epoch.through)}),
        pending: (epoch.pending as readonly {id: string}[]).map(result)}}),
    }
  })
}

export function dehydratePosition(value: Value, callOutcome: CallOutcomeLookup, retain: (value: Value) => string): Value {
  return mapPosition(value, state => ({
    ...state,
    turns: dehydrateTurns(state.turns as readonly Turn[], callOutcome, retain),
    ...(Array.isArray(state.notifications) && {notifications: state.notifications.map(item => dehydrateToolResult(item, callOutcome, retain))}),
  }))
}

export function collectDehydratedDeps(value: Value, blobs: Set<string>, calls?: Set<string>): void {
  if (!isObject(value)) return
  if (typeof value.instructionsRef === 'string') blobs.add(value.instructionsRef)
  if (typeof value.toolsRef === 'string') blobs.add(value.toolsRef)
  const visitResult = (item: unknown) => {
    if (isOutcomeRefResult(item)) blobs.add(item.outcomeRef)
    else if (calls && isRefResult(item)) calls.add(item.id)
  }
  const state = turnState(value)
  if (!state) return
  for (const turn of state.turns as readonly CompactTurn[]) {
    if (calls && !('response' in turn)) calls.add(turn.id)
    for (const result of turn.results) visitResult(result)
    for (const item of turn.notifications) visitResult(item)
  }
  if (Array.isArray(state.notifications)) for (const item of state.notifications) visitResult(item)
}

function hydrateToolResult<T extends ToolResult>(
  result: CompactToolResult<T>,
  blob: BlobLookup,
  callOutcome: CallOutcomeLookup,
  label: string,
): T {
  if (isRefResult(result)) {
    const outcome = callOutcome(result.id)
    if (!outcome) throw new Error(`Retained ${label} is unavailable: ${result.id}`)
    return {id: result.id, outcome, ...(result.portMessage && {portMessage: true})} as T
  }
  if (isOutcomeRefResult(result)) {
    const outcome = blob(result.outcomeRef)?.value as ToolResult['outcome'] | undefined
    if (!outcome) throw new Error(`Retained ${label} blob is unavailable: ${result.outcomeRef}`)
    return {id: result.id, outcome, ...(result.portMessage && {portMessage: true})} as T
  }
  return result
}

function hydrateTurns(
  turns: readonly Value[],
  blob: BlobLookup,
  callOutcome: CallOutcomeLookup,
): readonly Turn[] {
  return turns.map(raw => {
    const turn = raw as unknown as CompactTurn
    let response = turn.response
    if (response === undefined) {
      const outcome = callOutcome(turn.id)
      if (!outcome || outcome.status !== 'completed' || !isObject(outcome.value)) {
        throw new Error('Retained model response is unavailable: ' + turn.id)
      }
      const value = outcome.value as unknown as Turn['response']
      response = turn.stripState ? {...value, state: null} : value
    }
    const {id, response: _r, stripState: _s, results, notifications, ...rest} = turn
    return {
      id,
      response,
      results: results.map(item => hydrateToolResult(item, blob, callOutcome, 'tool outcome')),
      notifications: notifications.map(item => hydrateToolResult(item, blob, callOutcome, 'tool notification')),
      ...rest,
    } as Turn
  })
}

export function hydrateGenerationInput(value: Value, blob: BlobLookup, callOutcome: CallOutcomeLookup): Value {
  if (!isObject(value)) throw new Error('Invalid retained generation input')
  const {instructionsRef, toolsRef, ...rest} = value
  const instructions = typeof instructionsRef === 'string' ? blob(instructionsRef)?.value : value.instructions
  const tools = typeof toolsRef === 'string' ? blob(toolsRef)?.value : value.tools
  if (instructions === undefined || tools === undefined) throw new Error('Retained generation template is unavailable')
  return hydratePosition({...rest, instructions, tools}, blob, callOutcome)
}

export function hydratePosition(value: Value, blob: BlobLookup, callOutcome: CallOutcomeLookup): Value {
  return mapPosition(value, state => ({
    ...state,
    turns: hydrateTurns(state.turns as readonly Value[], blob, callOutcome),
    ...(Array.isArray(state.notifications) && {notifications: state.notifications.map(item => hydrateToolResult(item, blob, callOutcome, 'tool notification'))}),
  }))
}
