import {test} from 'node:test'
import assert from 'node:assert/strict'
import {IdleReopen} from '../composition/idle-reopen.ts'
import type {Machine} from '../machine/machine.ts'

// Incident 2026-10-17: reopening waited for a machine with no executions at
// all, so on any machine with History a change for the next opening (Cloud
// mail after an outage, its own mail access) never applied until a restart.
test('a reopen waits for an idle machine and happens once, never interrupting work', async () => {
  let idle = false, reopened = 0, quiesced = 0
  const machine = {available: true, generation: 7, quiesce: async (generation: number) => {
    assert.equal(generation, 7); quiesced++; return idle
  }} as unknown as Machine
  const reopen = new IdleReopen(() => true, () => {reopened++})
  reopen.settle(machine)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(quiesced, 0, 'Nothing is admitted before a change asks for the next opening')
  reopen.request(machine)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([quiesced, reopened], [1, 0], 'Work in progress keeps the current opening')
  idle = true
  reopen.settle(machine)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reopened, 1, 'The machine reopens at its next idle moment')
  reopen.settle(machine)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([quiesced, reopened], [2, 1], 'One request reopens once')
  const closing = new IdleReopen(() => false, () => {reopened++})
  closing.request(machine)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([quiesced, reopened], [2, 1], 'A closing opening is not quiesced again')
})
