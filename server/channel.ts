import type { Json } from '../machine/memory/value.ts'
import type {ServiceEndpointUse} from '../machine/services.ts'

export const observationReady = 'berry-observation-ready'
export const observationBridge = 'x-berry-observation-bridge'

// Host channels have disposable observations, unlike recorded execution ports.
export interface HostChannel {
  readonly name: string
  open?(): Promise<void>
  close?(): Promise<void>
  read(signal: AbortSignal): Promise<Json>
  send(value: Json, signal: AbortSignal): Promise<Json>
  endpoint?(id: string, signal: AbortSignal): Promise<ServiceEndpointUse>
  // Explicit OAuth redirect receiver. This is the only unauthenticated channel
  // entry; the owner must validate an unexpired state and single-use PKCE flow.
  // No bearer, secret value or general management action is accepted here.
  callback?(parameters: Readonly<Record<string, string>>, signal: AbortSignal): Promise<void>
  stream?(value: Json, signal: AbortSignal): AsyncIterable<Json>
  subscribe(signal: AbortSignal): AsyncIterable<Json>
}
