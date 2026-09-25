import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'

export function compose(path: string, bindings: readonly Binding[], capacity: number): Machine {
  const history = new History(new FileStore(path), randomUUID)
  try {
    return new Machine(new Control(history, bindings, new SystemClock(), capacity))
  } catch (error) {
    history.close()
    throw error
  }
}
