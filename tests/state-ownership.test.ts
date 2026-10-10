import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

test('State views share accepted History heads instead of admitting independent first writes', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-ownership')
  t.after(() => history.close())
  const first = new State(history), second = new State(history, 1024)
  const accepted = await first.set('documents', 'one', 0, {text: 'Original'})
  await assert.rejects(second.set('documents', 'one', 0, {text: 'Overwrite'}), /version conflict/)
  assert.deepEqual(await second.get('documents', 'one'), accepted)
  assert.deepEqual(second.keys('documents'), ['one'])
  assert.equal(second.version('documents'), accepted.version)
  const next = await second.set('documents', 'one', accepted.version, {text: 'Updated'})
  assert.deepEqual(await first.get('documents', 'one'), next)
  assert.deepEqual(await Array.fromAsync(first.versions('documents', 'one')), [next, accepted])
  assert.deepEqual(await new State(history).get('documents', 'one'), next, 'The accepted journal remains reconstructible')
})

test('independent State projections recheck key and collection conditions inside the common transaction', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-conditions')
  t.after(() => history.close())
  const writer = new State(history), reviewed = new State(history)
  const first = await writer.set('configuration', 'selected', 0, 'A')
  const observed = await reviewed.get('configuration', 'selected')
  assert.deepEqual(observed, first)
  const middle = await writer.set('configuration', 'selected', first.version, 'B')
  await writer.set('configuration', 'selected', middle.version, 'A')
  for (const condition of [{namespace: 'configuration', key: 'selected', version: observed.version},
    {namespace: 'configuration', version: first.version}]) {
    const before = history.revision
    await assert.rejects(reviewed.set('decisions', 'accepted', 0, true, undefined, [condition]), /version conflict/)
    assert.equal(history.revision, before)
  }
  assert.deepEqual(await writer.get('decisions', 'accepted'), {version: 0, value: null})
})

test('concurrent State owners cannot append a journal with two incompatible first heads', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-concurrent')
  t.after(() => history.close())
  const owners = [new State(history), new State(history)]
  const results = await Promise.allSettled(owners.map((owner, index) => owner.set('shared', 'head', 0, index)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected').length, 1)
  assert.doesNotThrow(() => new State(history))
})
