import { isObject } from '../../utils/object.ts'
import { encode, immutable, type Json } from '../memory/value.ts'
import { readContent, type Part } from '../ports/content.ts'
import type { Context } from './context.ts'
import { describeEvidenceText, textEvidence } from './evidence.ts'
import type {CompactionPolicy} from './policy.ts'
import {ModelConstraintError} from '../models/constraints.ts'

export type CompactionOptions = Readonly<{ max_tokens: number; keep_turns: number; summary?: string }>
export const compactionFields = Object.freeze(['max_tokens', 'keep_turns', 'summary'])

export function readCompactionOptions(value: unknown): CompactionOptions {
  const options = immutable(value) as CompactionOptions
  if (!isObject(options)
    || Object.keys(options).some(key => !compactionFields.includes(key))
    || !Number.isSafeInteger(options.max_tokens) || options.max_tokens < 1
    || !Number.isSafeInteger(options.keep_turns) || options.keep_turns < 0
    || options.summary !== undefined && (typeof options.summary !== 'string' || !options.summary.trim())) throw new Error('Invalid routine compaction options')
  return options
}

export function compactUntil(context: Context, options: CompactionOptions, overflow = false): number {
  const usage = context.turns.at(-1)?.response.usage
  const total = isObject(usage) ? (usage as Record<string, Json>).total_tokens : undefined
  const end = context.length - options.keep_turns
  return (overflow || typeof total === 'number' && Number.isSafeInteger(total) && total >= options.max_tokens)
    && end > context.selection.start ? end : context.selection.start
}

// Only semantic evidence enters summarization. Protocol continuation and private
// reasoning stay in the recorded history. Native media never becomes base64 prose.
export function summaryInput(context: Context, end: number, instructions: string, input: Json | undefined): Json {
  const media: Part[] = []
  const project = (value: Json | undefined, original = false): Json => {
    const content = readContent(value)
    if (!content) return original ? value ?? null : textEvidence(value ?? null)
    return { parts: content.parts.map(part => {
      if ('text' in part) return original ? part : {text: describeEvidenceText(part.text)}
      if (original) return { text: `[Original ${part.mediaType} input remains attached to primary model requests.]` }
      media.push(part)
      return { text: `[Evidence media ${media.length}: ${part.mediaType}]` }
    }) }
  }
  const text = encode({ instructions, input: project(input, true), previous_summary: context.selection.summary ?? null,
    exchanges: context.between(context.selection.start, end).map(({ id, messages, response, results, notifications }) => ({
      id, ...(messages === undefined ? {} : { messages: messages.map(message => ({...message, content: project(message.content)})) }),
      ...(notifications?.length ? {notifications: notifications.map(item => ({...item, outcome: {...item.outcome, content: project(item.outcome.content)}}))} : {}),
      response: { status: response.status, text: response.text, calls: response.calls },
      results: results.map(result => ({...result, outcome: {...result.outcome, content: project(result.outcome.content)}})),
    })) })
  return media.length ? {parts: [{text}, ...media]} : text
}

// Resource planning is shared machinery; native syntax merely supplies optional
// policy overrides. No author has to remember to enable the default.
export class Compaction {
  readonly options: CompactionOptions
  readonly #bytes: number

  constructor(contextLength: number, outputTokens: number, policy: CompactionPolicy) {
    const available = Math.max(1, contextLength - outputTokens)
    this.options = Object.freeze({max_tokens: Math.max(1, Math.min(Math.floor(available * policy.input_fraction), policy.max_input_tokens ?? Infinity)),
      keep_turns: policy.keep_turns})
    this.#bytes = available
  }

  until(context: Context, overflow = false): number {
    // On a concrete rejection, keep_turns is a preference, never a permanent
    // barrier. Complete exchanges are still the indivisible selection unit.
    const options = overflow ? {...this.options, keep_turns: 0} : this.options
    let end = compactUntil(context, options, overflow)
    if (end === context.selection.start) return end
    // Bound a summary request by choosing a prefix. A single large result can
    // still require chunking; do not discard it to make the estimate fit.
    while (end > context.selection.start + 1
      && textBytes(summaryInput(context, end, '', undefined)) > this.#bytes) end--
    return end
  }

  fragments(evidence: Json): readonly Json[] {
    const content = readContent(evidence)
    const parts: readonly Part[] = content?.parts ?? [{text: typeof evidence === 'string' ? evidence : encode(evidence)}]
    // Leave room for the rolling summary, instructions and provider envelopes.
    const limit = Math.max(64, Math.floor(this.#bytes / 2))
    const fragments: Json[] = []
    for (const part of parts) {
      if (!('text' in part)) { fragments.push({parts: [part]}); continue }
      let start = 0, length = 0, size = 0
      for (const character of part.text) {
        const point = character.codePointAt(0)!
        const bytes = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
        if (size + bytes > limit && length) {
          fragments.push(part.text.slice(start, start + length))
          start += length; length = 0; size = 0
        }
        length += character.length; size += bytes
      }
      if (length) fragments.push(part.text.slice(start))
    }
    return fragments
  }
}

function textBytes(input: Json): number {
  const content = readContent(input)
  const text = content ? content.parts.flatMap(part => 'text' in part ? [part.text] : []).join('') : encode(input)
  return new TextEncoder().encode(text).length
}

// The operation adapter measures every candidate's full prepared representation.
// This planner may partition text, never media or an already accepted request.
export function prepareFragment(fragment: Json, offset: number, length: number,
  prepare: (input: Json) => Json, exact = false): Readonly<{args: Json; length: number}> {
  for (;;) {
    if (typeof fragment === 'string') {
      const last = fragment.charCodeAt(offset + length - 1)
      if (last >= 0xd800 && last <= 0xdbff) length--
    }
    try {
      return {args: prepare(typeof fragment === 'string' ? fragment.slice(offset, offset + length) : fragment), length}
    } catch (error) {
      if (exact || typeof fragment !== 'string' || length <= 2 || !(error instanceof ModelConstraintError)
        || (error.content as {error?: {type?: string}})?.error?.type !== 'context_length_exceeded') throw error
      length = Math.floor(length / 2)
    }
  }
}
