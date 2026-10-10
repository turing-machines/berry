import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import type {Commit} from '../machine/history/store.ts'
import {address} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {limits, program, tool, TestClock} from './helpers.ts'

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
    override async get(sequence: number, ref: string): Promise<string | undefined> {
      if (this.dispatched && ref === address(operand)) {reading.resolve(); await release.promise}
      return super.get(sequence, ref)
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
