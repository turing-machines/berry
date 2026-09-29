import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'

test('State batch admits all compared names in one durable transition and restores the same versions', async t => {
  const history = await History.open(new MemoryStore(), () => 'batch'), state = new State(history)
  t.after(() => history.close())
  const writes = ['receipt', 'allowance', 'head'].map(key => ({namespace:'ui', key, version:0, value:key}))
  const before = history.revision, saved = await state.setBatch(writes)
  assert.equal(history.revision, before + 1)
  assert.equal(new Set(saved.map(value => value.version)).size, 1)
  await assert.rejects(state.setBatch([{namespace:'ui', key:'new',version:0,value:1}, ...writes]), /conflict/)
  assert.equal((await state.get('ui','new')).version, 0)
  await assert.rejects(state.setBatch([writes[0]!, writes[0]!]), /conflict|Duplicate/)
  assert.deepEqual(state.keys('ui', '', '', 2), ['allowance','head'])
  assert.deepEqual(state.keys('ui', '', 'head', 2), ['receipt'])
  const reopened = await History.open(new MemoryStore(), () => 'unused', {bundle:await history.export()})
  t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.deepEqual(await restored.get('ui','receipt'), saved[0])
  assert.deepEqual(restored.keys('ui','he'), ['head'])
})

test('lost batch acknowledgement exposes no partial state and reopens all accepted names', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'batch'), state = new State(history)
  const append = store.append.bind(store)
  store.append = async (...args) => {await append(...args); throw new Error('Lost acknowledgement')}
  await assert.rejects(state.setBatch(['a','b'].map(key => ({namespace:'n',key,version:0,value:key}))), /acknowledgement/)
  await assert.rejects(state.get('n','a'), /reopen/)
  assert.throws(() => state.keys('n'), /reopen/)
  const records = await Array.fromAsync(store.read()); await history.close()
  const reopened = await History.open(new MemoryStore(records), () => 'unused'); t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.deepEqual(restored.keys('n'), ['a','b'])
  assert.equal((await restored.get('n','a')).version, (await restored.get('n','b')).version)
})
