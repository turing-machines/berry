import type { Json } from '../memory/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Port } from '../ports/port.ts'
import type {ContentReader} from '../memory/retained.ts'

export type ToolResult = Readonly<{ isError: boolean; content: Json }>

// The trusted integration owns units, tariffs and extraction of original
// receipts. Estimates do no IO. Usage owns admission and monetary settlement.
export type ToolMetering = Readonly<{
  descriptor: Readonly<{currency: 'USD'; source: string; observed_at: string; rates: Readonly<Record<string, string>>}>
  estimate(args: unknown): Readonly<Record<string, string>>
  measure(result: ToolResult): Readonly<{quantities: Readonly<Record<string, string>>; evidence: Json}> | undefined
}>

export interface Tool {
  readonly definition: ToolDefinition
  readonly unavailable?: string | undefined
  // Optional immutable documentation owned by this installed Tool. Native load
  // may read this explicit graph under the Tool grant; it confers no authority.
  readonly content?: Readonly<{root: string; get(address: string): Json}>
  readonly metering?: ToolMetering
  // Synchronous projection of this owner's existing facts for one accepted call.
  // Must not perform IO, mutate state, or expose unrelated resources/secrets.
  observe?(callId: string): Json | undefined
  // Thrown Error messages/codes/causes become bounded recorded diagnostics.
  // Sanitize external SDK errors here, as with ordinary ToolResult content.
  // Throwing leaves effects unknown; only an explicit result describes success/failure.
  execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal; port?: Port; memory?: ContentReader }>): Promise<ToolResult>
  // Reconcile an accepted dispatch after its owner process was lost. Only this
  // adapter can establish a result or safely repeat an idempotent operation.
  // Undefined preserves uncertainty. Never called for terminal calls; returning
  // a result releases the old reservation. Throws do not establish that fact.
  recover?(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined>
}
