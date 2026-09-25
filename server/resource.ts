import type { Json } from '../machine/history/value.ts'

// Host resources have disposable observations, unlike recorded execution ports.
export interface Resource {
  readonly name: string
  read(signal: AbortSignal): Promise<Json>
  send(value: Json, signal: AbortSignal): Promise<Json>
  subscribe(signal: AbortSignal): AsyncIterable<Json>
}
