import { immutable } from '../memory/value.ts'
import { isReference, type Reference } from '../memory/memory.ts'
import { readGeneration, type GenerationInput, type GenerationTurn } from '../models/generation.ts'
import { validateMessage } from '../ports/port.ts'
import { tokenUsage } from '../models/usage.ts'

export type ContextSelection = Readonly<{ start: number; summary?: string }>
export type ContextTurn = GenerationTurn & Readonly<{ id: string }>
export type ContextState = Readonly<{ turns: readonly ContextTurn[]; selection: ContextSelection; references?: readonly Reference[] }>

export class Context {
  readonly turns: readonly ContextTurn[]
  readonly selection: ContextSelection
  readonly references: readonly Reference[]

  constructor(state: ContextState = { turns: [], selection: { start: 0 } }) {
    const saved = immutable(state)
    const ids = new Set<string>()
    const messages = new Set<string>()
    for (const turn of saved.turns) {
      if (typeof turn.id !== 'string' || !turn.id || ids.has(turn.id)) throw new Error('Invalid context turn identity')
      ids.add(turn.id)
      const response = readGeneration(turn.response)
      if (!['tool_calls', 'completed'].includes(response.status) || response.error !== undefined || turn.results.length !== response.calls.length
        || turn.results.some((result, index) => result.id !== response.calls[index]!.id)) {
        throw new Error('Context requires complete, ordered tool exchanges')
      }
      for (const message of turn.messages ?? []) {
        validateMessage(message, false)
        if (messages.has(message.id)) throw new Error('Invalid context message identity')
        messages.add(message.id)
      }
    }
    const { start, summary } = saved.selection
    if (Object.keys(saved.selection).some(key => !['start', 'summary'].includes(key))
      || !Number.isSafeInteger(start) || start < 0 || start > saved.turns.length
      || summary !== undefined && (typeof summary !== 'string' || !summary.trim() || start === 0)) {
      throw new Error('Invalid context selection')
    }
    this.turns = saved.turns
    this.selection = saved.selection
    this.references = saved.references ?? Object.freeze([])
    if (!Array.isArray(this.references) || this.references.some(ref => !isReference(ref))
      || new Set(this.references.map(ref => ref.$ref)).size !== this.references.length) throw new Error('Invalid retained context references')
    Object.freeze(this)
  }

  append(turn: ContextTurn): Context {
    return new Context({ ...this.state, turns: [...this.turns, turn] })
  }

  select(selection: ContextSelection): Context {
    return new Context({ ...this.state, selection })
  }

  retain(ref: Reference, held = true): Context {
    return new Context({ ...this.state, references: [...this.references.filter(item => item.$ref !== ref.$ref), ...(held ? [ref] : [])] })
  }

  get state(): ContextState {
    return { turns: this.turns, selection: this.selection, ...(this.references.length ? { references: this.references } : {}) }
  }

  get observation() {
    const last = this.turns.at(-1)
    const usage = last && tokenUsage(last.response.usage)
    return immutable({completed_turns: this.turns.length, omitted_turns: this.selection.start,
      has_summary: this.selection.summary !== undefined,
      ...(usage ? {last_reported_usage: usage} : {})})
  }

  compile(input: Omit<GenerationInput, 'turns' | 'summary'>): GenerationInput {
    return immutable({ ...input, turns: this.turns.slice(this.selection.start).map(({ response, results, messages, budget, observation }) => ({ response, results,
      ...(budget === undefined ? {} : { budget }),
      ...(observation === undefined ? {} : { observation }),
      ...(messages === undefined ? {} : { messages }) })),
      ...(this.selection.start === 0 ? {} : { summary: this.selection.summary ?? 'Earlier completed exchanges were omitted without a summary.' }) })
  }
}
