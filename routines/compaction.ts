import { isObject } from '../utils/object.ts'
import { encode, immutable, type Json } from '../machine/memory/value.ts'
import { Context } from '../machine/context/context.ts'
import { readContent } from '../machine/ports/content.ts'

export type CompactionOptions = Readonly<{ max_tokens: number; keep_turns: number; summary?: string }>

export function readCompactionOptions(value: unknown): CompactionOptions {
  const options = immutable(value) as CompactionOptions
  if (!isObject(options)
    || Object.keys(options).some(key => !['max_tokens', 'keep_turns', 'summary'].includes(key))
    || !Number.isSafeInteger(options.max_tokens) || options.max_tokens < 1
    || !Number.isSafeInteger(options.keep_turns) || options.keep_turns < 0
    || options.summary !== undefined && (typeof options.summary !== 'string' || !options.summary.trim())) throw new Error('Invalid routine compaction options')
  return options
}

export function compactUntil(context: Context, options: CompactionOptions): number {
  const usage = context.turns.at(-1)?.response.usage
  const total = isObject(usage) ? (usage as Record<string, Json>).total_tokens : undefined
  // The built-in summarizer reads text. Keep media-bearing exchanges until a
  // program supplies an explicit policy capable of summarizing their evidence.
  const media = context.turns.findIndex((turn, index) => index >= context.selection.start
    && [...(turn.messages?.map(message => message.content) ?? []), ...turn.results.map(result => result.outcome.content)]
      .some(content => readContent(content)?.parts.some(part => !('text' in part))))
  const end = Math.min(context.turns.length - options.keep_turns, media < 0 ? context.turns.length : media)
  return typeof total === 'number' && Number.isSafeInteger(total) && total >= options.max_tokens
    && end > context.selection.start ? end : context.selection.start
}

export function summaryInput(context: Context, end: number, instructions: string, input: Json | undefined): string {
  const content = readContent(input)
  const original = content ? { parts: content.parts.map(part => 'text' in part ? part
    : { text: `[Original ${part.mediaType} input remains attached to primary model requests.]` }) } : input ?? null
  return encode({ instructions, input: original, previous_summary: context.selection.summary ?? null,
    exchanges: context.turns.slice(context.selection.start, end).map(({ id, messages, response, results }) => ({
      id, ...(messages === undefined ? {} : { messages }),
      response: { status: response.status, text: response.text, calls: response.calls }, results,
    })) })
}
