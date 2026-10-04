import type {ServiceDriver, ServiceIO} from './services.ts'
import type {Recipient} from './endpoint.ts'
import type {ToolDefinition, Schema} from './control/tool-definition.ts'
import type {Json} from './memory/value.ts'

export interface ServiceConnectionAccess {
  authorize(recipient: Recipient, callId: string): Promise<void>
  validate(recipient: Recipient): void
  attach(service: string, io: ServiceIO, signal: AbortSignal, recipient: Recipient): void
  observe(service: string): Json
}

export interface HostedServiceDriver extends ServiceDriver {
  readonly definition?: ToolDefinition
  readonly restoreDefault?: boolean
  connect?(connections: ServiceConnectionAccess): void
  prepare?(input: Json, call: {id: string; signal: AbortSignal}): Promise<Json>
  observe?(record: Json | undefined): Json | undefined
}

export const instancePresentation: Schema = {type: 'string', enum: ['instance'], description: 'Explicitly attach this service view to the calling instance. The machine resolves its identity from the admitted call; no instance ID is accepted from input. Omit for an independent service. Attachment grants no additional authority and does not couple closing a view to stopping the service.'}
