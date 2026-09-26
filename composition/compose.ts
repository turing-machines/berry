import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Installations, type CompositionLoader } from '../machine/installations.ts'

type Options = Readonly<{
  bundle?: Uint8Array
  load?: CompositionLoader
  tools?: (machine: Machine) => readonly Binding[]
}>

export async function compose(path: string, bindings: readonly Binding[], capacity: number, options: Options = {}): Promise<Machine> {
  const { bundle } = options
  const assemble = (history: History): Machine => {
    const resources = new Bindings(bindings)
    const installations = new Installations(history, resources)
    const machine = new Machine(new Control(history, resources, new SystemClock(), capacity), installations)
    if (options.tools) resources.prepare(options.tools(machine))()
    if (options.load) installations.bind(options.load)
    return machine
  }
  // Validate recorded execution semantics before admitting a restoration to disk.
  if (bundle) {
    const candidate = await History.open(new MemoryStore(), randomUUID, bundle)
    try { await assemble(candidate).close() }
    finally { await candidate.close() }
  }
  const history = await History.open(new FileStore(path), randomUUID, bundle)
  try {
    return assemble(history)
  } catch (error) {
    await history.close()
    throw error
  }
}
