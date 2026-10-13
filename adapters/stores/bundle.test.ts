import {test} from 'node:test'
import assert from 'node:assert/strict'
import {BundleStore} from './bundle.ts'
import {MemoryStore} from './memory.ts'
import {History} from '../../machine/history/history.ts'
import {reference} from '../../machine/memory/memory.ts'
import {address} from '../../machine/memory/value.ts'

test('a streamed bundle reopens complete history with disk-backed value reads and no execution owner', async () => {
  const original = await History.open(new MemoryStore(), () => 'stream-history')
  const value = {text: 'Retained 🫐 evidence'.repeat(1000)}
  await original.commit(1, [{type: 'record', content: reference(address(value))}], [value])
  await original.commit(2, [{type: 'other', content: reference(address(value))}])
  const bytes = await original.export()
  async function* fragments() {for (let i = 0; i < bytes.length; i += 137) yield bytes.subarray(i, i + 137)}
  const store = await BundleStore.open(fragments())
  assert.deepEqual(await store.get([{sequence: 2, ref: address(value)}]), [undefined], 'A page belongs only to its original commit')
  const restored = await History.open(store, () => {throw new Error('Must preserve identity')}, {cacheBytes: 0})
  assert.deepEqual(restored.commits, original.commits)
  assert.deepEqual(await restored.value(address(value)), value)
  assert.deepEqual(await restored.export(), bytes)
  await assert.rejects(store.append(), /read-only/)
  await restored.close()
  await original.close()
  await assert.rejects(store.get([{sequence: 1, ref: address(value)}]), /closed/)
  for (const damaged of [bytes.slice(0, -1), Buffer.concat([bytes, Buffer.from('x')])]) {
    await assert.rejects(BundleStore.open((async function* () {yield damaged})()))
  }
  const controller = new AbortController()
  const interrupted = await BundleStore.open(fragments(), undefined, controller.signal)
  controller.abort(new Error('Assessment ended'))
  await assert.rejects(async () => {for await (const _ of interrupted.read()) { /* Must refuse before publication. */ }}, /Assessment ended/)
  await interrupted.close()
})
