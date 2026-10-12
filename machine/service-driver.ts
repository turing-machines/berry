import type {ServiceDriver, ServiceIO} from './services.ts'
import type {Recipient} from './endpoint.ts'
import type {ToolDefinition, Schema} from './control/tool-definition.ts'
import type {Json} from './memory/value.ts'
import type {Tool, ToolDelegation} from './control/tool.ts'
import type {CallAuthority, InvocationAuthority} from './invocation-authority.ts'

export interface ServiceConnectionAccess {
  authorize(recipient: Recipient, source: CallAuthority): Promise<InvocationAuthority | undefined>
  verify(recipient: Recipient, authority: InvocationAuthority | undefined): Promise<void>
  attach(service: string, io: ServiceIO, signal: AbortSignal, recipient: Recipient, authority: InvocationAuthority): Promise<void>
  observe(service: string): Json
}

export interface HostedServiceDriver extends ServiceDriver {
  readonly definition?: ToolDefinition
  readonly delegation?: ToolDelegation
  readonly restoreDefault?: boolean
  connect?(connections: ServiceConnectionAccess): void
  prepare?(input: Json, call: Parameters<Tool['execute']>[1]): Promise<Json>
  observe?(record: Json | undefined): Json | undefined
  // An exact grant variant shares the supplier's actual resource. It owns no
  // second service journal and cannot replace the selected driver by name.
  delegated?(grants: readonly string[]): {driver: HostedServiceDriver; configuration: Json}
}

export const instancePresentation: Schema = {type: 'string', enum: ['instance'], description: 'Explicitly attach this service view to the calling instance. The machine resolves its identity from the admitted call; no instance ID is accepted from input. Omit for an independent service. Attachment grants no additional authority and does not couple closing a view to stopping the service.'}
