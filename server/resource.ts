import type { Json } from '../machine/memory/value.ts'

// Host resources have disposable observations, unlike recorded execution ports.
export interface Resource {
  readonly name: string
  open?(): Promise<void>
  close?(): Promise<void>
  read(signal: AbortSignal): Promise<Json>
  send(value: Json, signal: AbortSignal): Promise<Json>
  stream?(value: Json, signal: AbortSignal): AsyncIterable<Json>
  subscribe(signal: AbortSignal): AsyncIterable<Json>
}
