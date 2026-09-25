import { Control } from './control/control.ts'
import type { Json } from './history/value.ts'
import type { Limits } from './control/limits.ts'
import type { Message } from './ports/port.ts'

export class Machine {
  readonly #control: Control
  constructor(control: Control) { this.#control = control }
  get id(): string { return this.#control.machineId }
  get available(): boolean { return this.#control.available }
  get revision(): number { return this.#control.revision }
  get generation(): number { return this.#control.generation }
  get executions() { return this.#control.executions }
  start(target: string, input: Json | undefined, permissions: readonly string[], limits: Limits, requestId?: string): string {
    return this.#control.start(target, input, permissions, limits, requestId)
  }
  run(id: string, signal?: AbortSignal) { return this.#control.run(id, signal) }
  cancel(id: string): void { this.#control.cancel(id) }
  resume(id: string, limits: Limits, permissions?: readonly string[]): string { return this.#control.resume(id, limits, permissions) }
  send(id: string, message: Message): number { return this.#control.send(id, message) }
  sendBatch(id: string, messages: readonly Message[]): readonly number[] { return this.#control.sendBatch(id, messages) }
  read(id: string, after = 0, limit = 64) { return this.#control.read(id, after, limit) }
  subscribe(id: string, options: Readonly<{ signal: AbortSignal; after?: number; limit?: number }>) {
    return this.#control.subscribe(id, options)
  }
  inspect(id: string, revision?: number) { return this.#control.view(id, revision) }
  value(ref: string): Json { return this.#control.value(ref) }
  export(): Uint8Array { return this.#control.export() }
  close(): void { this.#control.close() }
}
