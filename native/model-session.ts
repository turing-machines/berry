import {address, encode, immutable, type Json} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import {retainRequest} from '../machine/models/request.ts'
import {readGeneration, type GenerationResult} from '../machine/models/generation.ts'
import type {ModelSessionBinding} from '../machine/models/catalog.ts'
import type {Binding, Step, StepInput, StepHandler, CallRequest} from '../machine/control/step.ts'
import type {ModelSessionDescriptor} from '../machine/models/descriptor.ts'
import {readOutcome, type Outcome, type Target} from '../machine/control/call.ts'
import {validateInput} from '../machine/control/tool-definition.ts'
import type {ModelRoutineDefinition} from './definition.ts'
import {modelTools, type Dependency} from './content.ts'

type State = Readonly<{composition: string; phase: 'opening' | 'sending' | 'reading' | 'tools' | 'closing';
  session?: string; after: number; request?: string; pending?: GenerationResult['calls']; toolOffset?: number; final?: Outcome}>

export function modelSessionConnections(descriptor: ModelSessionDescriptor): readonly string[] {
  return descriptor.session.trigger === 'voice_activity' ? ["machine.call.read", "machine.call.send", "machine.call.cancel"] : ["machine.call.read", "machine.call.send"]
}

export function validateModelSessionRoutine(source: ModelRoutineDefinition, descriptor: ModelSessionDescriptor,
  tools: readonly {async?: boolean; output?: boolean}[]): void {
  const live = descriptor.session.trigger === 'voice_activity'
  if ((!live && source.port) || source.conversation || source.compaction || source.configure || source.next || source.definition.output
      || tools.some(tool => tool.async || tool.output)) throw new Error('The bounded session routine supports finite input and synchronous tools; conversation resume, live input, configuration, compaction, transfers and async tool protocols need an explicit supported profile')
}

// One prompt owns one bounded model use. Calls and observations still cross
// Control; SDK callbacks cannot execute dependencies or select another prompt.
export class ModelSessionRoutine {
  readonly binding: Binding
  readonly permissions: readonly string[]
  constructor(source: ModelRoutineDefinition, model: ModelSessionBinding & {settings: Readonly<Record<string, Json>>},
    composition: Json, tools: readonly Dependency[], permissions: readonly string[], id: string,
    modelTarget: Target, read: Target, send: Target, cancel?: Target) {
    const live = model.descriptor.session.trigger === 'voice_activity'
    validateModelSessionRoutine(source, model.descriptor, tools)
    const identity = address(composition)
    const dependencies = modelTools(new Map(tools.map(tool => [tool.name ?? tool.target.definition.name, immutable(tool)])))
    if (dependencies.size !== tools.length) throw new Error('Offered session tool names are ambiguous')
    const prepared = model.session.prepare({instructions: source.instructions,
      tools: [...dependencies].map(([name, tool]) => ({...tool.target.definition, name}))}, model.settings)
    this.permissions = Object.freeze([...permissions])
    if (live) {
      if (!source.port?.input || !source.port.output || !cancel) throw new Error("Continuous session prompts require both ports and granted machine.call.cancel")
      this.binding = Object.freeze({id, version: identity, definition: source.definition, port: source.port,
        step: liveSession(identity, prepared, model.descriptor, dependencies, modelTarget, read, send, cancel)})
      return
    }
    this.binding = Object.freeze({id, version: identity, definition: source.definition, step: async (input: StepInput): Promise<Step> => {
      const state = input.state as State | null, consume = [...input.results, ...(input.notifications ?? [])].map(result => result.id)
      const step = (next: State, calls: Step['calls'] = []): Step => ({state: next, consume, calls})
      const fail = (message: string): Step => ({state: input.state, consume, calls: [], result: {status: 'failed', content: message}})
      if (!state) {
        if (!input.memory) throw new Error('Session routine requires retained request memory')
        return {...step({composition: identity, phase: 'opening', after: 0},
          [{target: modelTarget, args: retainRequest(prepared, input.memory), permissions: [], async: true}]), again: true}
      }
      if (state.composition !== identity) return fail('Session state belongs to another preparation; it cannot be resumed')
      const session = input.calls.find(call => call.id === state.session) ?? input.calls[0]
      if (!session) return fail('Session call admission is missing')
      if (state.phase !== 'closing' && session.outcome) return {state, consume, calls: [], result: session.outcome.status === 'completed'
        ? {status: 'failed', content: 'Model session ended before the prompt completed'} : await readOutcome(session.outcome, ref => input.memory!.get(ref))}
      const sendCommand = (content: Json, next = state): Step => step({...next, session: session.id, phase: 'sending'},
        [{target: send, args: {call: session.id, content}, permissions: []}])
      const readPage = (next = state): Step => step({...next, phase: 'reading'},
        [{target: read, args: {call: session.id, after: next.after, limit: 8, wait: 1000}, permissions: []}])
      if (state.phase === 'opening') return sendCommand({type: 'respond', input: typeof input.input === 'string' ? input.input : encode(input.input ?? null)})
      if (state.phase === 'closing') {
        const last = input.calls.at(-1)!
        if (last.outcome && last.outcome.status !== 'completed') return {state, consume, calls: [], result: await readOutcome(last.outcome, ref => input.memory!.get(ref))}
        if (!session.outcome || !last.outcome) return step(state)
        return {state, consume, calls: [], result: session.outcome.status === 'completed' ? state.final! : await readOutcome(session.outcome, ref => input.memory!.get(ref))}
      }
      if (state.phase === 'tools') {
        const batch = input.calls.slice(state.toolOffset)
        if (batch.some(call => !call.outcome)) return step(state)
        let index = 0
        const results = await Promise.all(state.pending!.map(async call => ({id: call.id, output: call.error
          ? {status: 'failed', content: call.error} : await readOutcome(batch[index++]!.outcome!, ref => input.memory!.get(ref))})))
        return sendCommand({type: 'respond', results}, {...state, pending: [], toolOffset: input.calls.length})
      }
      const last = input.calls.at(-1)!
      if (!last.outcome) return step(state)
      if (last.outcome.status !== 'completed') return {state, consume, calls: [], result: await readOutcome(last.outcome, ref => input.memory!.get(ref))}
      if (state.phase === 'sending') {
        const receipt = (await readOutcome(last.outcome, ref => input.memory!.get(ref))).content as {messageId: string}
        if (typeof receipt.messageId !== 'string') return fail('Session command has no input admission receipt')
        return readPage({...state, request: receipt.messageId})
      }
      const page = (await readOutcome(last.outcome, ref => input.memory!.get(ref))).content as {cursor: number; records: {direction: string; content: Json}[]; outcome: Outcome | null}
      if (!Number.isSafeInteger(page.cursor) || !Array.isArray(page.records)) return fail('Invalid session observation page')
      const next = {...state, after: page.cursor}
      const event = page.records.filter(record => record.direction === 'output').map(record => record.content)
        .find(value => isObject(value) && value.type === 'session.response' && value.request === state.request)
      if (!event) return page.outcome ? fail('Session ended without the requested response') : readPage(next)
      const result = (event as {result: {isError: boolean; content: Json}}).result
      if (result.isError) return {state: next, consume, calls: [], result: {status: 'failed', content: result.content}}
      const response = readGeneration(result.content)
      if (response.calls.length) {
        const pending = response.calls.map(call => {
          const dependency = dependencies.get(call.name)
          if (!dependency) return {id: call.id, name: call.name, error: 'Function is outside this prompt preparation'}
          if (call.error) return call
          try {validateInput(dependency.target.definition, call.args); return call}
          catch {return {id: call.id, name: call.name, error: 'Function arguments do not satisfy the declared input schema'}}
        }).map(call => call.error ? {id: call.id, name: call.name, error: call.error} : call)
        const calls = pending.filter(call => !call.error).map(call => {
          const dependency = dependencies.get(call.name)!
          return {target: dependency.target, permissions: dependency.permissions,
            ...(call.args === undefined ? {} : {args: call.args}), ...(dependency.limits ? {limits: dependency.limits} : {})}
        })
        return {...step({...next, phase: 'tools', pending, toolOffset: input.calls.length}, calls), ...(!calls.length ? {again: true} : {})}
      }
      const final: Outcome = {status: response.status === 'completed' ? 'completed' : 'failed', content: response.status === 'completed' ? response.text : response}
      return step({...next, phase: 'closing', final}, [{target: send, args: {call: session.id, content: {type: 'close'}}, permissions: []}])
    }})
  }
}

type LiveState = {composition: string; after: number; listen?: number; request?: string; reader?: number;
  checked: number[]; cancelling: number[]; closing: boolean;
  tools: {id: string; name: string; call?: number; error?: string; cancelled?: boolean}[]}

// This is the same prompt's recorded state machine. Media callbacks only supply
// observations; all tool dispatch and cancellation remain ordinary child calls.
function liveSession(identity: string, prepared: Json, descriptor: ModelSessionDescriptor,
  dependencies: ReadonlyMap<string, Dependency>, model: Target, read: Target, send: Target, cancel: Target): StepHandler {
  return async input => {
    const consume = [...input.results, ...(input.notifications ?? [])].map(result => result.id)
    const fail = (message: string): Step => ({state: input.state, consume, calls: [], result: {status: 'failed', content: message}})
    if (input.messages.some(message => !isObject(message.content) || message.content.type !== 'close' || Object.keys(message.content).length !== 1))
      return fail('A continuous session prompt accepts only {type:close}; its source and duration were fixed at invocation')
    if (!input.state) {
      if (input.messages.length) return {state: null, consume, calls: [], consumeMessages: input.messages.map(message => message.id),
        result: {status: 'completed', content: {status: 'closed-before-listening'}}}
      const value = input.input
      if (!isObject(value) || Object.keys(value).length !== 1 || !isObject(value.audio)
        || Object.keys(value.audio).length !== 2 || typeof value.audio.call !== 'string' || !value.audio.call
        || !Number.isSafeInteger(value.audio.milliseconds) || Number(value.audio.milliseconds) < 10
        || Number(value.audio.milliseconds) % 10 || Number(value.audio.milliseconds) * 48 > descriptor.input_audio!.max_samples)
        return fail('Continuous session input requires exactly audio: {call: admitted parent callId, milliseconds: bounded duration in 10 ms increments}')
      if (!input.memory) throw new Error('Session routine requires retained request memory')
      return {state: {composition: identity, after: 0, checked: [], cancelling: [], closing: false, tools: []}, consume,
        calls: [{target: model, args: retainRequest(prepared, input.memory), permissions: [], async: true}], again: true}
    }
    const state = structuredClone(input.state) as LiveState
    if (state.composition !== identity) return fail('Session state belongs to another preparation; it cannot be resumed')
    const session = input.calls[0]
    if (!session) return fail('Session admission is missing')
    const calls: CallRequest[] = [], updates: NonNullable<Step['updates']>[number][] = []
    const add = (target: Target, args: Json, permissions: readonly string[] = [], dependency?: Dependency) => {
      const index = input.calls.length + calls.length
      calls.push({target, args, permissions, async: true, ...(dependency?.limits ? {limits: dependency.limits} : {})})
      return index
    }
    const command = (content: Json) => {
      const index = add(send, {call: session.id, content})
      state.checked.push(index)
      return index
    }
    const stop = (index: number) => {
      if (!state.cancelling.includes(index) && input.calls[index] && !input.calls[index]!.outcome) {
        state.cancelling.push(index)
        state.checked.push(add(cancel, {call: input.calls[index]!.id}))
      }
    }
    const finish = (): Step => ({state: state as Json, consume, calls, updates,
      consumeMessages: input.messages.map(message => message.id), wait: true})
    if (session.outcome) {
      if (session.outcome.status !== 'completed') return {...fail('Model session ended unsuccessfully'), result: await readOutcome(session.outcome, ref => input.memory!.get(ref))}
      for (let i = 1; i < input.calls.length; i++) if (input.calls[i]!.target?.id !== cancel.id) stop(i)
      if (calls.length || input.calls.some(call => !call.outcome)) return finish()
      return {state: state as Json, consume, calls: [], result: await readOutcome(session.outcome, ref => input.memory!.get(ref))}
    }
    for (const index of state.checked) {
      const call = input.calls[index]
      if (call?.outcome && call.outcome.status !== 'completed') return fail('Session command or cancellation was not admitted: ' + encode(await readOutcome(call.outcome, ref => input.memory!.get(ref))))
    }
    state.checked = state.checked.filter(index => !input.calls[index]?.outcome)
    if (state.listen === undefined) {
      state.closing = input.messages.length > 0
      state.listen = command(state.closing ? {type: 'close'} : {type: 'listen', audio: (input.input as {audio: Json}).audio})
      return finish()
    }
    const admitted = input.calls[state.listen]?.outcome
    if (!state.request && admitted?.status === 'completed') {
      const receipt = (await readOutcome(admitted, ref => input.memory!.get(ref))).content
      if (!isObject(receipt) || typeof receipt.messageId !== 'string') return fail('Listen command has no input admission receipt')
      state.request = receipt.messageId
    }
    if (input.messages.length && !state.closing) {state.closing = true; command({type: 'close'})}
    const reading = state.reader === undefined ? undefined : input.calls[state.reader]
    if (reading?.outcome) {
      if (reading.outcome.status !== 'completed') return fail('Session observation failed: ' + encode(await readOutcome(reading.outcome, ref => input.memory!.get(ref))))
      const page = (await readOutcome(reading.outcome, ref => input.memory!.get(ref))).content as {cursor: number; records: {direction: string; content: Json}[]}
      if (!Number.isSafeInteger(page.cursor) || !Array.isArray(page.records)) return fail('Invalid session observation page')
      state.after = page.cursor
      delete state.reader
      const cancelled = new Set(page.records.flatMap(record => {
        const value = record.content
        return record.direction === 'output' && isObject(value) && value.type === 'session.event' && value.request === state.request
          && isObject(value.event) && value.event.type === 'tool_call_cancelled' && Array.isArray(value.event.ids) ? value.event.ids : []
      }))
      for (const record of page.records) {
        if (record.direction !== 'output') continue
        updates.push({kind: 'message', content: record.content})
        const value = record.content
        if (!isObject(value) || value.type !== 'session.event' || value.request !== state.request || !isObject(value.event)) continue
        const event = value.event
        if (event.type === 'tool_call_cancelled') {
          if (!Array.isArray(event.ids)) return fail('Invalid provider cancellation observation')
          for (const id of event.ids) {
            const tool = state.tools.find(tool => tool.id === id)
            // A result may already have been sent. Its local outcome remains
            // recorded; provider cancellation cannot retrospectively undo it.
            if (!tool) continue
            tool.cancelled = true
            if (tool.call !== undefined) stop(tool.call)
          }
        } else if (event.type === 'response') {
          const result = event.result as {isError: boolean; content: Json}
          if (result.isError) return fail('Provider response failed: ' + encode(result.content))
          for (const requested of readGeneration(result.content).calls) {
            if (cancelled.has(requested.id)) continue
            if (state.tools.some(tool => tool.id === requested.id)) return fail('Repeated provider tool call')
            const dependency = dependencies.get(requested.name)
            let error = requested.error
            if (!dependency) error = 'Function is outside this prompt preparation'
            else if (!error) try {validateInput(dependency.target.definition, requested.args)} catch {error = 'Function arguments do not satisfy the declared input schema'}
            state.tools.push({id: requested.id, name: requested.name, ...(error ? {error} : {
              call: add(dependency!.target, requested.args ?? null, dependency!.permissions, dependency)})})
          }
        }
      }
    }
    for (const tool of state.tools) if (tool.cancelled && tool.call !== undefined) stop(tool.call)
    const active = state.tools.filter(tool => !tool.cancelled)
    if (!state.closing && active.length && active.every(tool => tool.error || input.calls[tool.call!]?.outcome)) {
      command({type: 'respond', results: await Promise.all(active.map(async tool => ({id: tool.id, output: tool.error
        ? {status: 'failed', content: tool.error} : await readOutcome(input.calls[tool.call!]!.outcome!, ref => input.memory!.get(ref))})))})
      state.tools = state.tools.filter(tool => tool.cancelled && tool.call !== undefined && !input.calls[tool.call]?.outcome)
    } else state.tools = state.tools.filter(tool => !tool.cancelled || tool.call !== undefined && !input.calls[tool.call]?.outcome)
    if (state.request && state.reader === undefined) state.reader = add(read, {call: session.id, after: state.after, limit: 8, wait: 1000})
    return finish()
  }
}
