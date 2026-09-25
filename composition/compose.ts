import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'

export function compose(path: string, bindings: readonly Binding[], capacity: number, bundle?: Uint8Array): Machine {
  // Validate recorded execution semantics before admitting a restoration to disk.
  if (bundle) {
    const candidate = new History(new MemoryStore(), randomUUID, bundle)
    try { new Control(candidate, bindings, new SystemClock(), capacity).close() }
    finally { candidate.close() }
  }
  const history = new History(new FileStore(path), randomUUID, bundle)
  try {
    return new Machine(new Control(history, bindings, new SystemClock(), capacity))
  } catch (error) {
    history.close()
    throw error
  }
}
