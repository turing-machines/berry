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
import {bundleLimits, validateBundleLimits, type BundleLimits} from '../machine/memory/bundle.ts'
import {references} from '../machine/memory/memory.ts'
import {closure} from '../machine/memory/closure.ts'
import {address} from '../machine/memory/value.ts'
import type { Clock } from '../machine/control/clock.ts'
import type { Store } from '../machine/history/store.ts'
import {Logger} from '../utils/log.ts'

type Options = Readonly<{
  bundle?: Uint8Array
  bundleLimits?: BundleLimits
  load?: CompositionLoader
  clock?: Clock
  log?: Logger
}>

type Capacity = number | ((history: History, state: State) => number | Promise<number>)
type RestoredMachine = Readonly<{machine: Machine; bind(bindings: readonly Binding[], load?: CompositionLoader, resources?: Promise<void>): Promise<void>}>

async function restore(history: History, bindings: readonly Binding[], capacity: Capacity, options: Pick<Options, 'clock' | 'log'>, preparing = false): Promise<RestoredMachine> {
  // Owners restore from History's snapshot and fold only its suffix; without
  // their sections, History reads every commit for a full fold.
  if (!State.restore(history, history.takeSection('state'))) await history.hydrate()
  const resources = new Bindings(bindings), state = new State(history)
  const installations = await Installations.open(history, resources, state, preparing)
  const slots = typeof capacity === 'function' ? await capacity(history, state) : capacity
  const machine = new Machine(await Control.open(history, resources, options.clock ?? new SystemClock(), slots, options.log,
    history.takeSection('control')), installations, state)
  history.evict()
  const release = preparing ? resources.defer([...machine.installations.flatMap(item => item.installation.bindings),
    ...machine.executions.flatMap(execution => [execution.target,
      ...(execution.position ? [execution.position.target] : []), ...execution.calls.flatMap(call => call.target ? [call.target] : [])])]) : () => {}
  let binding: Promise<void> | undefined
  return {machine, bind(supplied, load, acquisition) {
    if (binding) throw new Error('Restored machine capabilities are already binding')
    const preparations = (async () => {
      resources.prepare(supplied)()
      const lifecycle = (options.log ?? Logger.silent()).scope('assembly'), documentsStarted = lifecycle.time()
      // Installed documentation is ordinary retained content. Admit its complete
      // closure before load can record a value containing references to it.
      for (const binding of resources.implementations) if ('tool' in binding && binding.tool.content) {
        const content = binding.tool.content
        const values = [...closure(content.root, id => references(content.get(id)), bundleLimits.values)].map(id => {
          const value = content.get(id)
          if (address(value) !== id) throw Error('Tool documentation does not match its address')
          return value
        })
        await history.retain(content.get(content.root), values)
      }
      lifecycle.emit('info', 'assembly.documents', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(documentsStarted)})
      const installationsStarted = lifecycle.time()
      if (load) await installations.bind(load)
      lifecycle.emit('info', 'assembly.installations', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(installationsStarted), count: machine.installations.length})
    })()
    return binding = Promise.allSettled([preparations, acquisition]).then(results => {
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
    }).finally(release)
  }}
}

// Restoration reads accepted data and opens no installed implementation. The
// returned Machine has one lifetime owner immediately; capability binding is
// a subsequent operation and cannot silently close that owner's History.
export async function restoreMachine(storage: string | Store, capacity: Capacity, options: Pick<Options, 'clock' | 'log'> = {}): Promise<RestoredMachine> {
  const history = await History.open(typeof storage === 'string' ? new FileStore(storage) : storage, randomUUID,
    {snapshot: true, ...(options.log ? {log: options.log} : {})})
  try {return await restore(history, [], capacity, options, true)}
  catch (error) {await history.close(); throw error}
}

export async function compose(storage: string | Store, bindings: readonly Binding[] | ((machine: Machine) => readonly Binding[] | Promise<readonly Binding[]>),
  capacity: Capacity, options: Options = {}): Promise<Machine> {
  // Semantic validation and durable restoration must consume one captured input.
  // A Buffer's slice aliases its caller; copy into a private byte array instead.
  const supplied = options.bundle, allowance = {...options.bundleLimits ?? bundleLimits}
  if (supplied) {
    validateBundleLimits(allowance)
    if (supplied.byteLength > allowance.bytes) throw new Error('Bundle byte limit exceeded')
  }
  const bundle = supplied && new Uint8Array(supplied)
  const assemble = async (history: History, log = options.log): Promise<Machine> => {
    const restored = await restore(history, typeof bindings === 'function' ? [] : bindings, capacity,
      {...(options.clock ? {clock: options.clock} : {}), ...(log ? {log} : {})})
    try {
      await restored.bind(typeof bindings === 'function' ? await bindings(restored.machine) : [], options.load)
      return restored.machine
    } catch (error) {await restored.machine.close(); throw error}
  }
  // Validate recorded execution semantics before admitting a restoration to disk.
  if (bundle) {
    await History.open(new MemoryStore(), randomUUID, {bundle, bundleLimits: allowance}).then(async candidate => {
      try { await (await assemble(candidate, Logger.silent())).close() }
      finally { await candidate.close() }
    })
  }
  const history = await History.open(typeof storage === 'string' ? new FileStore(storage) : storage, randomUUID, {
    snapshot: true, ...(bundle ? {bundle, bundleLimits: allowance} : {}),
    ...(options.log ? {log: options.log} : {}),
  })
  try {
    return await assemble(history)
  } catch (error) {
    await history.close()
    throw error
  }
}
