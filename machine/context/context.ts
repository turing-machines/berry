import {address, immutable, type Json} from '../memory/value.ts'
import { isReference, type Reference } from '../memory/memory.ts'
import { readGeneration, type GenerationInput, type GenerationTurn } from '../models/generation.ts'
import { validateMessage } from '../ports/port.ts'
import { tokenUsage } from '../models/usage.ts'
import { hasKeys, isObject } from '../../utils/object.ts'

export type ContextSelection = Readonly<{start: number; summary?: string;
  observations?: readonly Readonly<{turn: string; call: string; description: string}>[];
  derivation?: Readonly<{source: string; calls: readonly string[]}>}>
export type ContextTurn = GenerationTurn & Readonly<{ id: string }>
// A disposable projection. Durable context is the trajectory's head/base pair.
export type ContextRead = Readonly<{reader: string; address: string; value: Json}>
export type ContextState = Readonly<{ turns: readonly ContextTurn[]; selection: ContextSelection; offset?: number;
  lastReportedUsage?: NonNullable<ReturnType<typeof tokenUsage>>; references?: readonly Reference[]; reads?: readonly ContextRead[]; inheritedCalls?: readonly string[] }>

export class Context {
  readonly turns: readonly ContextTurn[]
  readonly selection: ContextSelection
  readonly inheritedCalls: readonly string[]
  readonly references: readonly Reference[]
  readonly reads: readonly ContextRead[]
  readonly offset: number
  readonly lastReportedUsage: ContextState['lastReportedUsage']

  constructor(state: ContextState = { turns: [], selection: { start: 0 } }) {
    const saved = immutable(state)
    this.offset = saved.offset ?? 0
    this.lastReportedUsage = saved.lastReportedUsage
    if (!Number.isSafeInteger(this.offset) || this.offset < 0) throw new Error('Invalid context projection offset')
    const ids = new Set<string>()
    const messages = new Set<string>()
    this.inheritedCalls = saved.inheritedCalls ?? Object.freeze([])
    if (this.inheritedCalls.some(id => typeof id !== 'string' || !id) || new Set(this.inheritedCalls).size !== this.inheritedCalls.length) throw new Error('Invalid inherited call identities')
    const receipts = new Set(this.inheritedCalls), delivered = new Set<string>()
    for (const turn of saved.turns) {
      if (typeof turn.id !== 'string' || !turn.id || ids.has(turn.id)) throw new Error('Invalid context turn identity')
      ids.add(turn.id)
      for (const notification of turn.notifications ?? []) {
        if (!receipts.has(notification.id) || delivered.has(notification.id)
          || !['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(notification.outcome.status)) {
          throw new Error('Context notification requires one outstanding accepted call')
        }
        delivered.add(notification.id)
      }
      const response = readGeneration(turn.response)
      if (turn.replay !== undefined && turn.replay !== 'portable') throw new Error('Invalid context replay representation')
      if (!['tool_calls', 'completed'].includes(response.status) || response.error !== undefined || turn.results.length !== response.calls.length
        || turn.results.some((result, index) => result.id !== response.calls[index]!.id)) {
        throw new Error('Context requires complete, ordered tool exchanges')
      }
      for (const result of turn.results) if (result.outcome.status === 'accepted') {
        const receipt = result.outcome.content
        if (!isObject(receipt) || !hasKeys(receipt, ['callId', 'executionId']) || typeof receipt.callId !== 'string' || !receipt.callId
          || receipt.executionId !== null && (typeof receipt.executionId !== 'string' || !receipt.executionId)
          || receipts.has(receipt.callId)) throw new Error('Invalid context call receipt')
        receipts.add(receipt.callId)
      }
      for (const message of turn.messages ?? []) {
        validateMessage(message, false)
        if (messages.has(message.id)) throw new Error('Invalid context message identity')
        messages.add(message.id)
      }
    }
    const { start, summary } = saved.selection
    if (Object.keys(saved.selection).some(key => !['start', 'summary', 'observations', 'derivation'].includes(key))
      || !Number.isSafeInteger(start) || start < this.offset || start > this.offset + saved.turns.length
      || summary !== undefined && (typeof summary !== 'string' || !summary.trim() || start === 0)) {
      throw new Error('Invalid context selection')
    }
    const observations = new Set<string>()
    for (const item of saved.selection.observations ?? []) {
      const turn = saved.turns.find(turn => turn.id === item.turn)
      const result = turn?.results.find(result => result.id === item.call)
      const key = address({turn: item.turn, call: item.call})
      if (!hasKeys(item, ['turn', 'call', 'description']) || typeof item.description !== 'string' || !item.description.trim()
        || !turn || this.offset + saved.turns.indexOf(turn) < start || !result || result.outcome.status === 'accepted' || observations.has(key))
        throw new Error('Derived observation requires a distinct retained terminal tool result')
      observations.add(key)
    }
    const derivation = saved.selection.derivation
    if (derivation && (!summary || !hasKeys(derivation, ['source', 'calls']) || !isReference({$ref: derivation.source})
      || !Array.isArray(derivation.calls) || !derivation.calls.length
      || derivation.calls.some(id => typeof id !== 'string' || !id) || new Set(derivation.calls).size !== derivation.calls.length))
      throw new Error('Invalid context summary derivation')
    this.turns = saved.turns
    this.selection = saved.selection
    this.references = saved.references ?? Object.freeze([])
    if (!Array.isArray(this.references) || this.references.some(ref => !isReference(ref))
      || new Set(this.references.map(ref => ref.$ref)).size !== this.references.length) throw new Error('Invalid retained context references')
    this.reads = saved.reads ?? Object.freeze([])
    if (!Array.isArray(this.reads) || this.reads.some(read => !read.reader || address(read.value) !== read.address
      || !this.references.some(ref => ref.$ref === read.address)) || new Set(this.reads.map(read => read.address)).size !== this.reads.length)
      throw new Error('Invalid retained context reads')
    Object.freeze(this)
  }

  append(turn: ContextTurn): Context {
    return new Context({ ...this.state, turns: [...this.turns, turn] })
  }

  select(selection: ContextSelection): Context {
    return new Context({ ...this.state, selection })
  }

  retain(ref: Reference, held = true, read?: ContextRead): Context {
    return new Context({ ...this.state, references: [...this.references.filter(item => item.$ref !== ref.$ref), ...(held ? [ref] : [])],
      reads: [...this.reads.filter(item => item.address !== ref.$ref), ...(held ? read ? [read] : this.reads.filter(item => item.address === ref.$ref) : [])] })
  }

  // A prefix edit invalidates opaque continuations already produced under it.
  // Retain their originals and record the public replay choice so restart and
  // later requests cannot accidentally restore the incompatible wire form.
  portable(): Context {
    return new Context({...this.state, turns: this.turns.map(turn => ({...turn, replay: 'portable'}))})
  }

  get state(): ContextState {
    return { turns: this.turns, selection: this.selection, ...(this.offset ? {offset: this.offset} : {}),
      ...(this.lastReportedUsage ? {lastReportedUsage: this.lastReportedUsage} : {}),
      ...(this.inheritedCalls.length ? {inheritedCalls: this.inheritedCalls} : {}), ...(this.references.length ? { references: this.references } : {}), ...(this.reads.length ? {reads: this.reads} : {}) }
  }

  get length(): number { return this.offset + this.turns.length }

  between(start: number, end = this.length): readonly ContextTurn[] {
    if (start < this.offset || end > this.length || end < start) throw new Error('Context range is outside the captured projection')
    return this.turns.slice(start - this.offset, end - this.offset)
  }

  get observation() {
    const last = this.turns.at(-1)
    const usage = last ? tokenUsage(last.response.usage) : this.lastReportedUsage
    return immutable({completed_turns: this.length, omitted_turns: this.selection.start,
      has_summary: this.selection.summary !== undefined,
      ...(this.selection.observations?.length ? {derived_observations: this.selection.observations.length} : {}),
      ...(usage ? {last_reported_usage: usage} : {})})
  }

  compile(input: Omit<GenerationInput, 'turns' | 'summary'>): GenerationInput {
    return immutable({ ...input, turns: this.between(this.selection.start).map(({ id, response, results, messages, budget, observation, notifications, callModes, replay }) => {
      const selected = this.selection.observations?.filter(item => item.turn === id) ?? []
      return {response, results: results.map(result => {
        const view = selected.find(item => item.call === result.id)
        return view && result.outcome.status !== 'accepted' ? {...result, outcome: {...result.outcome, content: {context_observation: {
          description: view.description, source: {turn: id, call: result.id, digest: address(result.outcome.content)},
          notice: 'Derived observation; the original result remains in recorded history. This description may omit details and grants no read authority. Its source identifies the original turn, call and content digest. Use it to locate relevant evidence, not to certify an unobserved detail. Recover the exact retained result through an authorized context reader before a decision that depends on omitted content.',
        }}}} : result
      // Editing an earlier result can invalidate opaque continuation in later
      // turns too. The selected view explicitly uses public replay throughout.
      }), ...(this.selection.observations?.length || replay === 'portable' ? {replay: 'portable' as const} : {}),
      ...(callModes === undefined ? {} : {callModes}),
      ...(notifications?.length ? {notifications} : {}),
      ...(budget === undefined ? {} : { budget }),
      ...(observation === undefined ? {} : { observation }),
      ...(messages === undefined ? {} : { messages }) }
    }),
      ...(this.selection.start === 0 ? {} : { summary: this.selection.summary ?? 'Earlier completed exchanges were omitted without a summary.' }) })
  }
}
