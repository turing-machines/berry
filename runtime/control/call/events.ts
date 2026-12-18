import type {Retain} from '../../history/journal.ts'
import type {StoredEventInput} from '../../history/store.ts'
import {Content} from '../../memory/content.ts'
import type {Operands} from '../../memory/operands.ts'
import {isReference, reference, references} from '../../memory/reference.ts'
import type {Value} from '../../memory/value.ts'
import {isGenerationContract, type GenerationInput} from '../../models/generation.ts'
import {readGenerationResult} from '../../models/generation-result.ts'
import {turnObservation} from '../../models/turn-observation.ts'
import {dehydrateGenerationInput, generationInputEncoding, type CallInputEncoding, type CallOutcomeLookup} from '../../models/turn-refs.ts'
export type {CallOutcomeLookup}
import {isObject, sameValue} from '../../../utils/object.ts'
import type {Outcome} from '../outcome.ts'

const inlineEventBytes = 16 * 1024

function hasMedia(value: Value): boolean {
  if (value === null || typeof value !== 'object') return false
  if (isObject(value) && typeof value.mediaType === 'string' && typeof value.raw === 'string') return true
  return Object.values(value).some(hasMedia)
}

// Project raw values exactly once. A reference supplied as data is itself a value.
export function projectEventField(content: Content, retain: (content: Content) => string): Value {
  if (content.bytes <= inlineEventBytes && !hasMedia(content.value) && !isReference(content.value)) return content.value
  return reference(retain(content))
}

function projectEventOutcome(outcome: Outcome, byteLimit: number, retain: (content: Content) => string): Value {
  return {status: outcome.status, value: projectEventField(new Content(outcome.value, byteLimit), retain)}
}

// Single SSOT for public projection of a GenerationInput in History (shared by
// both Call emission and hydrated model.request reads).
export function projectModelRequest(req: GenerationInput): Record<string, Value> {
  const turns = req.turns.map(turn => ({id: turn.id, results: turn.results, ...turnObservation(turn)}))
  const {correction: _c, userInput: _u, ...obs} = turnObservation(req)
  return {
    ...(req.epoch && {epoch: req.epoch}),
    ...(req.portable && {portable: req.portable}),
    ...obs,
    instructions: req.instructions,
    input: req.input,
    ...(req.stream && {stream: true}),
    tools: req.tools,
    turns,
  }
}

export function projectModelOutcome(outcome: Outcome): Outcome {
  if (outcome.status !== 'completed') return outcome
  const {content, calls, usage} = readGenerationResult(outcome.value)
  return {status: outcome.status, value: {content, calls, usage}}
}

export function isModelExchangeCall({contract, parentImports, bindingId, isTool, isInternal}:
  Pick<CallEventContext, 'contract' | 'parentImports' | 'bindingId' | 'isTool' | 'isInternal'>): boolean {
  if (!parentImports || isTool || isInternal || !isGenerationContract(contract)) return false
  return Object.values(parentImports).includes(bindingId)
}

export function eventFiles(value: Value, operands: Operands): readonly string[] | undefined {
  const found = references(value).filter(ref => operands[ref] === 'file')
  return found.length ? found : undefined
}

export type CallEventContext = Readonly<{
  id: string
  threadId: string
  parentId: string | null
  parentIsRoot: boolean
  bindingId: string
  contract: unknown
  parentImports: Readonly<Record<string, string>> | undefined
  createdAt: number
  isTool: boolean
  isInternal: boolean
  name?: string | undefined
  byteLimit: number
  operands: Operands
  publishedThreadCall: string | null
  callOutcome: CallOutcomeLookup
  primaryInput: () => Value
}>

export function buildPortEvent(
  ctx: Pick<CallEventContext, 'id' | 'threadId' | 'parentId' | 'publishedThreadCall'>,
  direction: 'input' | 'output',
  content: Content,
  operands: Operands,
): (retain: Retain) => StoredEventInput {
  const primaryIo = ctx.parentId === null ? true : undefined
  const published = direction === 'output' && ctx.publishedThreadCall === ctx.id ? true : undefined
  const files = eventFiles(content.value, operands)
  return retain => ({
    kind: 'io.' + direction,
    call: ctx.id,
    thread: ctx.threadId,
    parent: null,
    ...(primaryIo && {primaryIo}),
    ...(published && {published}),
    ...(files && {files}),
    body: {content: projectEventField(content, retain)},
  })
}

export function buildAdmissionEvents(ctx: CallEventContext, argument: Content) {
  const events: ((retain: Retain) => StoredEventInput)[] = []
  if (isModelExchangeCall(ctx)) {
    const input = argument.value as GenerationInput
    const content: Content[] = []
    const capture = (value: Value) => {
      const item = new Content(value, ctx.byteLimit)
      content.push(item)
      return item.ref
    }
    const inputRef = capture(dehydrateGenerationInput(input, ctx.callOutcome, capture))
    events.push(() => ({
      kind: 'model.request',
      call: ctx.id,
      thread: ctx.threadId,
      parent: ctx.parentId,
      body: {inputRef},
    }))
    if (!input.epoch && !input.turns.length && ctx.parentIsRoot && sameValue(input.input, ctx.primaryInput())) {
      events.push(retain => ({
        kind: 'message',
        call: ctx.id,
        thread: ctx.threadId,
        parent: ctx.parentId,
        body: {role: 'user', content: projectEventField(new Content(input.input, ctx.byteLimit), retain)},
      }))
    }
    for (const msg of input.userInput ?? []) {
      events.push(retain => ({
        kind: 'message',
        call: ctx.id,
        thread: ctx.threadId,
        parent: ctx.parentId,
        body: {role: 'user', content: projectEventField(new Content(msg, ctx.byteLimit), retain)},
      }))
    }
    return {events, content, inputRef, inputEncoding: generationInputEncoding as CallInputEncoding}
  }
  const typed = isGenerationContract(ctx.contract)
  const files = eventFiles(argument.value, ctx.operands)
  events.push(retain => ({
    kind: ctx.isTool ? 'tool.call' : 'call.input',
    call: ctx.id,
    thread: ctx.threadId,
    parent: ctx.parentId,
    ...(files && {files}),
    body: {
      binding: ctx.bindingId,
      ...(ctx.name && {name: ctx.name}),
      input: projectEventField(typed ? new Content(projectModelRequest(argument.value as GenerationInput), ctx.byteLimit) : argument, retain),
      startedAt: ctx.createdAt,
    },
  }))
  if (ctx.publishedThreadCall && ctx.isTool && ctx.parentId === ctx.publishedThreadCall) {
    events.push(() => ({
      kind: 'tool.started',
      call: ctx.id,
      thread: ctx.threadId,
      parent: ctx.parentId,
      published: true,
      body: {binding: ctx.bindingId},
    }))
  }
  return {events, content: [argument], inputRef: argument.ref, inputEncoding: undefined as CallInputEncoding | undefined}
}

export function buildOutcomeEvents(
  ctx: CallEventContext,
  outcome: Outcome,
  endedAt: number | undefined,
): ((retain: Retain) => StoredEventInput)[] {
  const out: ((retain: Retain) => StoredEventInput)[] = []
  if (isModelExchangeCall(ctx)) {
    if (outcome.status !== 'completed') {
      out.push(retain => ({
        kind: 'call.outcome',
        call: ctx.id,
        thread: ctx.threadId,
        parent: ctx.parentId,
        body: {outcome: projectEventOutcome(outcome, ctx.byteLimit, retain)},
      }))
    } else {
      const {content, calls} = readGenerationResult(outcome.value)
      if (content !== null) {
        out.push(retain => ({
          kind: 'message',
          call: ctx.id,
          thread: ctx.threadId,
          parent: ctx.parentId,
          body: {role: 'assistant', content: projectEventField(new Content(content, ctx.byteLimit), retain)},
        }))
      }
      if (calls.length) {
        out.push(retain => ({
          kind: 'model.proposal',
          call: ctx.id,
          thread: ctx.threadId,
          parent: ctx.parentId,
          body: {proposals: projectEventField(new Content(calls, ctx.byteLimit), retain)},
        }))
      }
    }
    return out
  }
  const typed = isGenerationContract(ctx.contract)
  const projected = typed ? projectModelOutcome(outcome) : outcome
  const files = eventFiles(projected.value, ctx.operands)
  const durationMs = endedAt !== undefined ? Math.max(0, endedAt - ctx.createdAt) : undefined
  out.push(retain => ({
    kind: ctx.isTool ? 'tool.result' : 'call.outcome',
    call: ctx.id,
    thread: ctx.threadId,
    parent: ctx.parentId,
    ...(files && {files}),
    body: {
      binding: ctx.bindingId,
      ...(ctx.name && {name: ctx.name}),
      outcome: projectEventOutcome(projected, ctx.byteLimit, retain),
      ...(endedAt !== undefined && {endedAt}),
      ...(durationMs !== undefined && {durationMs}),
    },
  }))
  if (ctx.publishedThreadCall) {
    if (ctx.publishedThreadCall === ctx.id) {
      out.push(() => ({
        kind: 'thread.finished',
        call: ctx.id,
        thread: ctx.threadId,
        parent: ctx.parentId,
        published: true,
        body: {status: outcome.status},
      }))
    } else if (ctx.isTool && ctx.parentId === ctx.publishedThreadCall) {
      out.push(() => ({
        kind: 'tool.finished',
        call: ctx.id,
        thread: ctx.threadId,
        parent: ctx.parentId,
        published: true,
        body: {status: outcome.status},
      }))
    }
  }
  return out
}

export function buildEvidenceEvent(
  ctx: Pick<CallEventContext, 'id' | 'threadId' | 'parentId' | 'contract' | 'byteLimit'>,
  evidence: Outcome,
): (retain: Retain) => StoredEventInput {
  const projected = isGenerationContract(ctx.contract) ? projectModelOutcome(evidence) : evidence
  return retain => ({
    kind: 'call.evidence',
    call: ctx.id,
    thread: ctx.threadId,
    parent: ctx.parentId,
    body: {outcome: projectEventOutcome(projected, ctx.byteLimit, retain)},
  })
}
