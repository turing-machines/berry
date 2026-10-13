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

export async function compose(storage: string | Store, bindings: readonly Binding[] | ((machine: Machine) => readonly Binding[] | Promise<readonly Binding[]>),
  capacity: number | ((history: History, state: State) => number | Promise<number>), options: Options = {}): Promise<Machine> {
  // Semantic validation and durable restoration must consume one captured input.
  // A Buffer's slice aliases its caller; copy into a private byte array instead.
  const supplied = options.bundle, allowance = {...options.bundleLimits ?? bundleLimits}
  if (supplied) {
    validateBundleLimits(allowance)
    if (supplied.byteLength > allowance.bytes) throw new Error('Bundle byte limit exceeded')
  }
  const bundle = supplied && new Uint8Array(supplied)
  const assemble = async (history: History, log = options.log): Promise<Machine> => {
    const resources = new Bindings(typeof bindings === 'function' ? [] : bindings)
    const state = new State(history)
    const installations = await Installations.open(history, resources, state)
    const slots = typeof capacity === 'function' ? await capacity(history, state) : capacity
    const machine = new Machine(await Control.open(history, resources, options.clock ?? new SystemClock(), slots, log), installations, state)
    if (typeof bindings === 'function') resources.prepare(await bindings(machine))()
    const lifecycle = (log ?? Logger.silent()).scope('assembly'), documentsStarted = lifecycle.time()
    // Installed documentation is ordinary retained content. Admit its complete
    // closure before load can record a value containing references to it.
    for(const binding of resources.implementations)if('tool' in binding && binding.tool.content){
      const content=binding.tool.content
      const values=[...closure(content.root,id=>references(content.get(id)),bundleLimits.values)].map(id=>{
        const value=content.get(id)
        if(address(value)!==id)throw Error('Tool documentation does not match its address')
        return value
      })
      await history.retain(content.get(content.root),values)
    }
    lifecycle.emit('info', 'assembly.documents', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(documentsStarted)})
    const installationsStarted = lifecycle.time()
    if (options.load) await installations.bind(options.load)
    lifecycle.emit('info', 'assembly.installations', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(installationsStarted), count: machine.installations.length})
    return machine
  }
  // Validate recorded execution semantics before admitting a restoration to disk.
  if (bundle) {
    await History.open(new MemoryStore(), randomUUID, {bundle, bundleLimits: allowance}).then(async candidate => {
      try { await (await assemble(candidate, Logger.silent())).close() }
      finally { await candidate.close() }
    })
  }
  const history = await History.open(typeof storage === 'string' ? new FileStore(storage) : storage, randomUUID, {
    ...(bundle ? {bundle, bundleLimits: allowance} : {}),
    ...(options.log ? {log: options.log} : {}),
  })
  try {
    return await assemble(history)
  } catch (error) {
    await history.close()
    throw error
  }
}
