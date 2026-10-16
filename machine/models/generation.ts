import type { Json } from '../memory/value.ts'
import type { Outcome, CallReceipt } from '../control/call.ts'
import type { Tool } from '../control/tool.ts'
import type { Schema, ToolDefinition } from '../control/tool-definition.ts'
import type { Message } from '../ports/port.ts'
import type { Retry } from './error.ts'
import type { Budget } from '../control/limits.ts'
import type { StepInput } from '../control/step.ts'
import type { tokenUsage } from './usage.ts'
import type { ToolChoice } from './tool-choice.ts'

export type GenerationObservation = Readonly<{
  execution?: NonNullable<StepInput['observation']>
  model: Readonly<{connection: string; context_tokens: number; max_output_tokens: number; configuration?: string}>
  context: Readonly<{completed_turns: number; omitted_turns: number; has_summary: boolean;
    derived_observations?: number;
    last_reported_usage?: NonNullable<ReturnType<typeof tokenUsage>>}>
  previous_cycle_ms?: number
}>

export type GenerationResult = Readonly<{
  status: 'completed' | 'tool_calls' | 'incomplete' | 'refused'
  incomplete_details?: Readonly<{ reason: 'max_output_tokens' }>
  text: string
  // A fully received inference can fail output-schema or representation
  // validation. This diagnostic permits bounded corrective feedback. Transport
  // uncertainty and refusal must never acquire a recoverable error here.
  error?: string
  calls: readonly Readonly<{ id: string; name: string; args?: Json; error?: string }>[]
  continuation: Json
  usage: Json
  metadata: Json
}>

export type GenerationTurn = Readonly<{
  // Explicit derived replay after changing model resources. Settings and tool
  // choice alone never request a rewrite of earlier provider continuation.
  replay?: 'portable'
  callModes?: Readonly<Record<string, 'sync' | 'async'>>
  budget?: Budget
  observation?: GenerationObservation
  messages?: readonly Message[]
  response: GenerationResult
  results: readonly Readonly<{ id: string; outcome: Outcome | CallReceipt }>[]
  notifications?: readonly CallNotification[]
}>

export type CallNotification = Readonly<{ id: string; outcome: Outcome }>

export type GenerationInput = Readonly<{
  budget?: Budget
  observation?: GenerationObservation
  retry?: Retry
  instructions: string
  input?: Json
  inputSchema?: Schema
  callModes?: Readonly<Record<string, 'sync' | 'async'>>
  tools: readonly ToolDefinition[]
  toolChoice?: ToolChoice
  output?: Schema
  summary?: string
  messages?: readonly Message[]
  notifications?: readonly CallNotification[]
  turns: readonly GenerationTurn[]
}>

// Preparation is pure. Its credential-free result is recorded before execute.
// Continuation data belongs to the selected adapter, never to Control.
export interface Generation extends Tool {
  readonly admission?: Json | undefined
  // The input this connection can carry, before preparation: an image beyond
  // its media bound is given as a smaller copy. Originals stay in History.
  admit?(input: GenerationInput): Promise<GenerationInput>
  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged?: boolean): Json
}

export function readGeneration(value: Json): GenerationResult {
  const result = value as GenerationResult
  if (!result || !['completed', 'tool_calls', 'incomplete', 'refused'].includes(result.status)
    || typeof result.text !== 'string' || !Array.isArray(result.calls)
    || result.continuation === undefined || result.usage === undefined || result.metadata === undefined) throw new Error('Invalid generation result')
  const details = result.incomplete_details
  if (result.error !== undefined && (!['completed', 'incomplete'].includes(result.status) || typeof result.error !== 'string' || !result.error.trim()))
    throw new Error('Invalid generation error')
  if (details !== undefined && (result.status !== 'incomplete' || !details || Array.isArray(details)
    || details.reason !== 'max_output_tokens' || Object.keys(details).length !== 1)) throw new Error('Invalid incomplete generation details')
  const ids = new Set<string>()
  for (const call of result.calls) {
    if (!call || typeof call.id !== 'string' || !call.id || ids.has(call.id) || typeof call.name !== 'string' || !call.name) {
      throw new Error('Invalid model tool call')
    }
    if (call.error !== undefined && (typeof call.error !== 'string' || !call.error.trim() || Object.hasOwn(call, 'args'))) {
      throw new Error('Invalid model tool call error')
    }
    ids.add(call.id)
  }
  if ((result.status === 'tool_calls') !== (result.calls.length > 0)) throw new Error('Inconsistent generation completion')
  return result
}
