import { encode, immutable, type Json } from '../machine/history/value.ts'
import { Context } from '../machine/context/context.ts'

export type ContextOptions = Readonly<{ max_tokens: number; keep_turns: number; summary?: string }>

export function readContextOptions(value: unknown): ContextOptions {
  const options = immutable(value) as ContextOptions
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['max_tokens', 'keep_turns', 'summary'].includes(key))
    || !Number.isSafeInteger(options.max_tokens) || options.max_tokens < 1
    || !Number.isSafeInteger(options.keep_turns) || options.keep_turns < 0
    || options.summary !== undefined && (typeof options.summary !== 'string' || !options.summary.trim())) throw new Error('Invalid routine context options')
  return options
}

export function compactUntil(context: Context, options: ContextOptions): number {
  const usage = context.turns.at(-1)?.response.usage
  const total = usage && typeof usage === 'object' && !Array.isArray(usage) ? (usage as Record<string, Json>).total_tokens : undefined
  const end = context.turns.length - options.keep_turns
  return typeof total === 'number' && Number.isSafeInteger(total) && total >= options.max_tokens
    && end > context.selection.start ? end : context.selection.start
}

export function summaryInput(context: Context, end: number, instructions: string, input: Json | undefined): string {
  return encode({ instructions, input: input ?? null, previous_summary: context.selection.summary ?? null,
    exchanges: context.turns.slice(context.selection.start, end) })
}
