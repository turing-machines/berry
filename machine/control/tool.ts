import type { Json } from '../memory/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Port } from '../ports/port.ts'
import type {ContentReader} from '../memory/retained.ts'

// Only an integration can establish that the exact operation may be repeated.
// Control owns the allowance, wait and durable attempts; callers do not retry it.
export type RetryRequest = Readonly<{kind: 'transient' | 'rate_limit' | 'connection'; after_ms?: number; mode?: 'recover'}>
export type ToolResult = Readonly<{ isError: boolean; content: Json; retry?: RetryRequest }>

// The trusted integration owns units, tariffs and extraction of original
// receipts. Estimates do no IO. Usage owns admission and monetary settlement.
export type ToolMetering = Readonly<{
  descriptor: Readonly<{currency: 'USD'; source: string; observed_at: string; rates: Readonly<Record<string, string>>;
    // The integration qualifies estimate() as a per-operation charge ceiling.
    // Unknown actual charges remain reserved, including after owner loss.
    reservation?: 'ceiling'} | {funding: 'account-quota'; source: string; observed_at: string; meters: readonly string[]}>
  estimate(args: unknown): Readonly<Record<string, string>>
  // A bounded observation may cover unknown cost without inventing quantities.
  // Its ceiling is priced with the original tariff and retained as provisional.
  measure(result: ToolResult): Readonly<({quantities: Readonly<Record<string, string>>; ceiling?: never}
    | {ceiling: Readonly<Record<string, string>>; quantities?: never}) & {evidence: Json}> | undefined
}>

// Documentation snapshots carry read authority only, never a callable Target.
export type ToolContent = Readonly<{root: string; get(address: string): Json}>

export interface Tool {
  readonly definition: ToolDefinition
  readonly unavailable?: string | undefined
  // Optional immutable documentation owned by this installed Tool. Native load
  // may read this explicit graph under the Tool grant; it confers no authority.
  readonly content?: ToolContent & Readonly<{retained?: readonly ToolContent[]}>
  readonly metering?: ToolMetering
  // Synchronous projection of this owner's existing facts for one accepted call.
  // Must not perform IO, mutate state, or expose unrelated resources/secrets.
  observe?(callId: string): Json | undefined
  // Thrown Error messages/codes/causes become bounded recorded diagnostics.
  // Sanitize external SDK errors here, as with ordinary ToolResult content.
  // Throwing leaves effects unknown; only an explicit result describes success/failure.
  execute(args: unknown, call: Readonly<{ id: string; attempt?: Readonly<{id: string; number: number}>; signal: AbortSignal; port?: Port; memory?: ContentReader }>): Promise<ToolResult>
  // Reconcile an accepted dispatch after its owner process was lost. Only this
  // adapter can establish a result or safely repeat an idempotent operation.
  // Undefined preserves uncertainty. Never called for terminal calls; returning
  // a result releases the old reservation. Throws do not establish that fact.
  recover?(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined>
}
