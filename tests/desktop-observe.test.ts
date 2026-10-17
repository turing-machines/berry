import assert from 'node:assert/strict'
import {test} from 'node:test'

const {requireQuiescent} = await import(new URL('../scripts/desktop-observe.mjs', import.meta.url).href)
const observation = () => ({
  '/calls': [], '/resources/usage': {pending: 0, outstanding: 0, since: 10},
  '/machine': {machineId: 'machine', generation: 1, revision: 20},
  current: {machineId: 'machine', generation: 1, revision: 20},
  global: {revision: 20, unresolvedCalls: 0,
    executions: [{status: 'idle', waitingInput: true, unresolved: 0}], outstandingUsageReceipts: [] as any[]},
})
const cancelled = () => ({key: 'receipt', version: 15,
  call: {id: 'original', dispatched: true, outcome: {status: 'cancelled'}}})

test('live preparation selection preserves financial uncertainty from a cancelled or unknown original call', () => {
  const data = observation()
  data['/resources/usage'].outstanding = 2
  data.global.outstandingUsageReceipts.push(cancelled(),
    {key: 'stopped', version: 16, call: {id: 'stopped', dispatched: true, outcome: {status: 'unknown'}}})
  const original = JSON.stringify(data)
  requireQuiescent(data)
  assert.equal(JSON.stringify(data), original)
  data.global.outstandingUsageReceipts[1]!.call.outcome = null as any
  assert.throws(() => requireQuiescent(data), /original terminal outcome/)
})

test('live preparation selection refuses detached Control work even when the UI is idle', () => {
  const data = observation()
  data.global.executions.push({status: 'running', waitingInput: false, unresolved: 1})
  assert.throws(() => requireQuiescent(data), /active or non-input waiting work/)
})

test('live preparation selection refuses active Usage and missing original financial evidence', () => {
  const data = observation()
  data['/resources/usage'].pending = 1
  assert.throws(() => requireQuiescent(data), /active operation/)
  data['/resources/usage'].pending = 0
  data['/resources/usage'].outstanding = 1
  assert.throws(() => requireQuiescent(data), /Every outstanding Usage/)
  data.global.outstandingUsageReceipts.push({...cancelled(), call: null})
  assert.throws(() => requireQuiescent(data), /original terminal outcome/)
})

test('live preparation selection refuses duplicated receipts and a changing machine', () => {
  const data = observation()
  data['/resources/usage'].outstanding = 2
  data.global.outstandingUsageReceipts.push(cancelled(), cancelled())
  assert.throws(() => requireQuiescent(data), /distinct/)
  const fresh = observation()
  fresh.current.revision++
  assert.throws(() => requireQuiescent(fresh), /changed during observation/)
})
