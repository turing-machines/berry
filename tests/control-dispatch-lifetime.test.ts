import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import type {Commit} from '../machine/history/store.ts'
import {packDocument} from '../machine/memory/document.ts'
import {EncodedValue} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {limits, program, tool, TestClock} from './helpers.ts'
import type {Binding} from '../machine/control/step.ts'
import {setImmediate} from 'node:timers/promises'

for (const cut of ['withdrawal', 'deadline'] as const) test(`Control ${cut} during a cold operand read cannot begin a Tool operation`, {timeout: 10_000}, async () => {
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const operand = {message: 'original operand'}
  class DelayedStore extends MemoryStore {
    dispatched = false
    override async append(sequence: number, record: string): Promise<void> {
      await super.append(sequence, record)
      if ((JSON.parse(record).commit as Commit).events.some(event =>
        event && typeof event === 'object' && 'type' in event && event.type === 'call.dispatched')) this.dispatched = true
    }
    override async get(locations: Parameters<MemoryStore['get']>[0]) {
      if (this.dispatched && locations.some(item => item.ref === packDocument(new EncodedValue(operand), () => {}).root.$ref)) {reading.resolve(); await release.promise}
      return super.get(locations)
    }
  }
  let operations = 0
  const bindings = new Bindings([program(({state}) => state === null
    ? {state: [], consume: [], calls: [{target: 'echo', args: operand}]}
    : {state: [], consume: [], calls: [], result: {status: 'completed', content: []}}),
  tool(async () => {operations++; return {isError: false, content: 'external effect'}})])
  const store = new DelayedStore(), clock = new TestClock()
  const history = await History.open(store, () => 'dispatch-owner', {cacheBytes: 0})
  const control = await Control.open(history, bindings, clock, 1)
  const id = await control.start('main', undefined, ['echo'], limits)
  const pumping = control.pump()
  try {
    await reading.promise
    const closing = cut === 'withdrawal' ? control.close() : Promise.resolve()
    if (cut === 'deadline') clock.time = limits.deadline + 1
    release.resolve()
    await Promise.all([pumping, closing])
    assert.equal(operations, 0, 'The original lifetime must still permit actual invocation after storage IO')
    if (cut === 'deadline') assert.equal(control.view(id).calls[0]!.outcome?.status, 'deadline')
    await control.close()
    const reopened = await Control.open(await History.open(new MemoryStore(await Array.fromAsync(store.read())), () => 'unused'), bindings, clock, 1)
    try {
      assert.equal(reopened.view(id).calls[0]!.dispatched, true, 'Original durable dispatch evidence stays intact')
      await reopened.pump()
      assert.equal(operations, 0, 'Reopening cannot infer permission to replay an uncertain dispatch')
      assert.equal(reopened.view(id).calls[0]!.outcome?.status, cut === 'withdrawal' ? 'unknown' : 'deadline')
    } finally {await reopened.close()}
  } finally {release.resolve(); await pumping.catch(() => {}); await control.close()}
})

for (const cut of ['withdrawal', 'deadline'] as const) test(`Control ${cut} during historical authority reconstruction cannot begin Tool recovery`, {timeout: 10_000}, async () => {
  let recoveries = 0
  const bindings = new Bindings([
    {id: 'main', version: '1', definition: {name: 'main', description: 'Establish the original caller position'}, step: () =>
      ({state: null, consume: [], calls: [], result: {status: 'completed', content: null}, next: {target: 'delegate'}})},
    {id: 'delegate', version: '1', definition: {name: 'delegate', description: 'Admit before narrowing'}, step: ({state}) => state === null
      ? {state: true, consume: [], calls: [{target: 'effect', async: true}], again: true}
      : {state: null, consume: [], calls: [], result: {status: 'completed', content: null}, next: {target: 'next', permissions: []}}},
    {id: 'next', version: '1', definition: {name: 'next', description: 'Wait under narrowed authority'},
      step: () => ({state: null, consume: [], calls: []})},
    {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Retained external operation'},
      execute: async () => new Promise(() => {}),
      recover: async () => {recoveries++; return {isError: false, content: 'receipt'}}}},
  ] satisfies Binding[])
  const original = new MemoryStore(), clock = new TestClock()
  const first = await Control.open(await History.open(original, () => 'authority-lifetime'), bindings, clock, 1)
  const id = await first.start('main', undefined, ['delegate', 'effect', 'next'], limits)
  for (let i = 0; i < 4; i++) {await first.pump(); await setImmediate()}
  assert.equal(first.view(id).position?.target.id, 'next')
  await first.close()
  const reading = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  class DelayedAuthority extends MemoryStore {
    recovering = false
    override async append(sequence: number, record: string) {
      await super.append(sequence, record)
      if ((JSON.parse(record).commit as Commit).events.some(event =>
        event && typeof event === 'object' && 'type' in event && event.type === 'call.recovering')) this.recovering = true
    }
    override async get(locations: Parameters<MemoryStore['get']>[0]) {
      if (this.recovering) {reading.resolve(); await release.promise}
      return super.get(locations)
    }
  }
  const store = new DelayedAuthority(await Array.fromAsync(original.read()))
  const control = await Control.open(await History.open(store, () => 'unused', {cacheBytes: 0}), bindings, clock, 1)
  const pumping = control.pump()
  try {
    await reading.promise
    const closing = cut === 'withdrawal' ? control.close() : Promise.resolve()
    if (cut === 'deadline') clock.time = limits.deadline + 1
    release.resolve()
    await Promise.all([pumping, closing])
    assert.equal(recoveries, 0, 'The operation lifetime is checked after reading its historical authority')
    assert.equal(control.view(id).calls[0]!.dispatched, true, 'The original uncertain dispatch remains recorded')
  } finally {release.resolve(); await pumping.catch(() => {}); await control.close()}
})
