import { randomUUID } from 'node:crypto'
import { FileStore } from '../adapters/stores/file.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { Control } from '../machine/control/control.ts'
import { History } from '../machine/history/history.ts'
import { State } from '../machine/history/state.ts'
import { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { Installations, type CompositionLoader } from '../machine/installations.ts'
import type { BundleLimits } from '../machine/memory/bundle.ts'
import type { Clock } from '../machine/control/clock.ts'
import type { Store } from '../machine/history/store.ts'

type Options = Readonly<{
  bundle?: Uint8Array
  bundleLimits?: BundleLimits
  load?: CompositionLoader
  clock?: Clock
}>

export async function compose(storage: string | Store, bindings: readonly Binding[] | ((machine: Machine) => readonly Binding[]), capacity: number, options: Options = {}): Promise<Machine> {
  const { bundle } = options
  const assemble = async (history: History): Promise<Machine> => {
    const resources = new Bindings(typeof bindings === 'function' ? [] : bindings)
    const state = new State(history)
    const installations = await Installations.open(history, resources, state)
    const machine = new Machine(await Control.open(history, resources, options.clock ?? new SystemClock(), capacity), installations, state)
    if (typeof bindings === 'function') resources.prepare(bindings(machine))()
    if (options.load) await installations.bind(options.load)
    return machine
  }
  // Validate recorded execution semantics before admitting a restoration to disk.
  if (bundle) {
    await History.open(new MemoryStore(), randomUUID, { bundle, ...(options.bundleLimits ? { bundleLimits: options.bundleLimits } : {}) }).then(async candidate => {
      try { await (await assemble(candidate)).close() }
      finally { await candidate.close() }
    })
  }
  const history = await History.open(typeof storage === 'string' ? new FileStore(storage) : storage, randomUUID, {
    ...(bundle ? { bundle } : {}), ...(options.bundleLimits ? { bundleLimits: options.bundleLimits } : {}),
  })
  try {
    return await assemble(history)
  } catch (error) {
    await history.close()
    throw error
  }
}
