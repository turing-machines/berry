import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sessionUIFixture} from './fixtures/session-ui.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FaultStore} from './helpers.ts'

const allowance = (now: number) => ({calls:8,steps:24,concurrency:1,deadline:now+30000})

test('thread input deduplicates through terminal successors, rejects changed bytes and never selects a continuation or renewed deadline', async t => {
  const f = await sessionUIFixture();t.after(f.close)
  const id = await f.start('input'), limits = allowance(f.clock.now())
  const receipt = await f.machine.sendThread(id,{id:'once',content:'load'},limits)
  await f.machine.cancel(id)
  const second = await f.machine.sendThread(id,{id:'next',content:'load'},limits)
  assert.notEqual(second.executionId,id)
  await f.machine.cancel(second.executionId)
  assert.deepEqual(await f.machine.sendThread(id,{id:'once',content:'load'},{...limits,deadline:1}),receipt)
  await assert.rejects(f.machine.sendThread(id,{id:'once',content:'different'},limits),/Conflicting/)
  await assert.rejects(f.machine.sendThread(second.executionId,{id:'child',content:'load'},limits),/Thread input requires a thread/)
  const before = f.machine.executions.length
  await assert.rejects(f.machine.sendThread(id,{id:'expired',content:'load'},{...limits,deadline:1}),/Deadline/)
  assert.equal(f.machine.executions.length,before)
  const signal = AbortSignal.abort()
  await assert.rejects(f.machine.sendThread(id,{id:'cancelled',content:'load'},limits,signal),{name:'AbortError'})
  assert.equal(f.machine.executions.length,before)
})

test('input delivery recovers across continuation and port append acknowledgement gaps using the same recorded deadline', async t => {
  for (const offset of [0,1]) for (const after of [false,true]) {
    const store = new FaultStore(), f = await sessionUIFixture(store);t.after(f.close)
    const id = await f.start('input'), limits = allowance(f.clock.now())
    await f.machine.cancel(id)
    store.failAt = f.machine.revision+offset;store.after=after
    await assert.rejects(f.machine.sendThread(id,{id:'once',content:'load'},limits),/failure|acknowledgement/)
    await f.close()
    const reopened = await sessionUIFixture(new MemoryStore(await Array.fromAsync(store.read())));t.after(reopened.close)
    const receipt = await reopened.machine.sendThread(id,{id:'once',content:'load'},limits)
    assert.equal(reopened.machine.executions.length,2)
    assert.equal(reopened.machine.inspect(receipt.executionId).limits.deadline,limits.deadline)
    assert.equal((await reopened.machine.read(receipt.executionId)).records.filter(record=>record.direction==='input').length,1)
    assert.deepEqual(await reopened.machine.sendThread(id,{id:'once',content:'load'},limits),receipt)
  }
})
