import type { Json } from '../memory/value.ts'
import type { ToolDefinition } from './tool-definition.ts'
import type { Port } from '../ports/port.ts'
import type {ContentReader} from '../memory/retained.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// A privileged Tool may bind or invoke work under this explicitly supplied
// authority. Ordinary calls still use their admitted caller's permissions.
// This belongs to the exact Target, not arguments or a mutable discovery row.
export type ToolDelegation = Readonly<{permissions: readonly string[]; defaults: readonly string[]}>

export function validateDelegation(value: unknown): asserts value is ToolDelegation {
  const permissions = (items: unknown): items is readonly string[] => Array.isArray(items) && items.length <= 4096
    && items.every(id => typeof id === 'string' && id.length > 0 && id.length <= 512 && !id.includes('\0'))
    && new Set(items).size === items.length
  if (!isObject(value) || !hasKeys(value, ['permissions', 'defaults']))
    throw new Error('Tool delegation requires explicit permissions and defaults within that grant')
  const {permissions: granted, defaults} = value
  if (!permissions(granted) || !permissions(defaults) || defaults.some(id => !granted.includes(id)))
    throw new Error('Tool delegation requires explicit permissions and defaults within that grant')
}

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

// One granted provider can supply multiple exact callable contracts. Selection
// is local metadata, never an invocation or authority grant. The captured target
// retains both the supplier identity and the selected original contract.
export type ToolCatalog = Readonly<{
  // Join this supplier's already-owned initial acquisition. Observation never
  // starts or retries IO; unrelated grants and the host UI need not wait.
  ready?(): Promise<void>
  list(): readonly Readonly<{name: string; selection: string; definition: ToolDefinition}>[]
  resolve(selection: string, definition: ToolDefinition): Tool | undefined
}>

export interface Tool {
  readonly catalog?: ToolCatalog
  readonly definition: ToolDefinition
  readonly delegation?: ToolDelegation | undefined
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
  execute(args: unknown, call: Readonly<{ id: string; attempt?: Readonly<{id: string; number: number}>; signal: AbortSignal; port?: Port; memory?: ContentReader;
    // True only when this call's output is connected to its caller's output.
    output?: boolean;
    // Original caller authority, before any later transfer. Absence from a
    // direct host is not permission to use an ambient installation ceiling.
    permissions?: readonly string[] }>): Promise<ToolResult>
  // Reconcile an accepted dispatch after its owner process was lost. Only this
  // adapter can establish a result or safely repeat an idempotent operation.
  // Undefined preserves uncertainty. Never called for terminal calls; returning
  // a result releases the old reservation. Throws do not establish that fact.
  recover?(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined>
  // End what a completed call left running for its session, such as a command
  // session, once that session has ended. Idempotent; a call that left nothing
  // running is a no-op.
  release?(callId: string): Promise<void>
}
