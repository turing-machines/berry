import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { targetOf, type Binding, type StepHandler } from '../machine/control/step.ts'
import type {BoundComposition, Entry} from '../machine/installations.ts'
import {grant} from '../machine/permissions.ts'
import type { Tool } from '../machine/control/tool.ts'
import type { Store } from '../machine/history/store.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import {readTrajectory} from '../machine/context/trajectory.ts'
import {readRequest} from '../machine/models/request.ts'
import type {Reference} from '../machine/memory/memory.ts'
import type {Json} from '../machine/memory/value.ts'
import {testLog} from './diagnostics.ts'

export async function modelState(owner: {value(ref: string): Promise<Json>}, ref: string): Promise<Json> {
  const value = await owner.value(ref) as {data: Reference; context?: Reference}
  const memory = {get: (ref: string) => owner.value(ref)}
  const data = await memory.get(value.data.$ref)
  return value.context ? {...data as Record<string, Json>, context: (await readTrajectory(value.context, memory, true)).context} : data
}

export async function modelRequest(owner: {value(ref: string): Promise<Json>}, ref: string): Promise<Json> {
  return await readRequest(await owner.value(ref), {get: (ref: string) => owner.value(ref)}) as Json
}

export class TestClock extends SystemClock {
  time = 1_000
  override now(): number { return this.time }
}

export class RetryClock extends TestClock {
  override async wait(milliseconds: number, signal?: AbortSignal) {
    if (signal && milliseconds < 25000) {signal.throwIfAborted(); this.time += milliseconds; return}
    await super.wait(milliseconds, signal)
  }
}

export const limits = { calls: 20, steps: 20, concurrency: 4, deadline: 10_000 }

export function program(step: StepHandler, id = 'main'): Binding {
  return { id, version: '1', definition: { name: id, description: 'Test program', output: { type: 'array', items: { type: 'string' } } }, step }
}

export function tool(execute: Tool['execute'], id = 'echo'): Binding {
  return { id, version: '1', tool: { definition: { name: id, description: 'Test tool' }, execute } }
}

export const batch: StepHandler = ({ state, results }) => {
  if (state === null) return { state: [], consume: [], calls: [{ target: 'echo', args: 'same' }, { target: 'echo', args: 'same' }] }
  const next = [...state as readonly string[], ...results.map(result => String(result.outcome.content))]
  return { state: next, consume: results.map(result => result.id), calls: [],
    ...(next.length === 2 ? { result: { status: 'completed' as const, content: next } } : {}) }
}

// The grant the machine admits for a directly loaded export (42d9467b): its
// pinned permissions plus its declared optional ones among the supplied Tools
// its preparation was granted. A preparation no longer captures that inventory.
export function admittedGrant(bound: Pick<BoundComposition, 'optional' | 'supplied'>, entry: Entry, grants: readonly string[],
  supplied: readonly Binding[]): readonly string[] {
  return grant(entry.permissions, bound.optional?.[entry.name], (bound.supplied ?? []).filter(id => grants.includes(id)), supplied.map(targetOf))
}

export async function setup(bindings: readonly Binding[], store: Store = new MemoryStore(), clock = new TestClock(), capacity = 4, log = testLog()) {
  const history = await History.open(store, () => 'test-machine', {log})
  const resources = new Bindings(bindings)
  const control = (await Control.open(history, resources, clock, capacity, log))
  return { store, clock, history, control, bindings: resources }
}

export async function flush(): Promise<void> { await new Promise(resolve => setImmediate(resolve)) }

export class FaultStore implements Store {
  readonly inner = new MemoryStore()
  failAt = Infinity
  after = false
  read(): AsyncIterable<string> { return this.inner.read() }
  entries(after?: number, limit?: number): AsyncIterable<string> { return this.inner.entries(after, limit) }
  loadSnapshot() { return this.inner.loadSnapshot() }
  saveSnapshot(snapshot: Parameters<Store['saveSnapshot']>[0]) { return this.inner.saveSnapshot(snapshot) }
  get(locations: Parameters<Store['get']>[0]) { return this.inner.get(locations) }
  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): Promise<void> { return this.inner.initialize(records) }
  async append(sequence: number, record: string): Promise<void> {
    if (sequence === this.failAt && !this.after) throw new Error('Injected persistence failure')
    await this.inner.append(sequence, record)
    if (sequence === this.failAt) throw new Error('Injected lost acknowledgement')
  }
  async close(): Promise<void> { await this.inner.close() }
  async reset(sequence: number, record: string): Promise<void> { await this.inner.reset(sequence, record) }
}
