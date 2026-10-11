import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {address, encode} from '../machine/memory/value.ts'
import {reference} from '../machine/memory/memory.ts'
import type {Commit} from '../machine/history/store.ts'

test('erasure retains the reviewed revision while storage boundaries are pending', async () => {
  const origin: Commit = {version: 1, machineId: 'original-machine', sequence: 0, previous: null, events: [], values: []}
  const latest: Commit = {...origin, sequence: 1, previous: reference(address(origin))}
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let cleaned = false, erased = false, closed = false
  const reviewed = {machineId: origin.machineId, generation: 0, revision: 1}
  const pending = History.erase({
    boundaries: async () => {entered.resolve(); await release.promise; return [origin, latest].map(commit => ({sequence: commit.sequence, commit: encode(commit), hash: address(commit)}))},
    reset: async () => {erased = true}, close: async () => {closed = true},
  }, reviewed, () => {cleaned = true})
  const outcome = pending.then(() => undefined, error => error)
  await entered.promise
  reviewed.revision = 2
  release.resolve()
  assert.match(String(await outcome), /History changed after reset preparation/)
  assert.equal(cleaned, false)
  assert.equal(erased, false)
  assert.equal(closed, true)
})
