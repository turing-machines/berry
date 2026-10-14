import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Api} from '../clients/shared/api.ts'
import {Host} from '../composition/host.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {HostChannel} from '../server/channel.ts'
import {program} from './helpers.ts'

test('machine observations project changed resources from their live owner', async t => {
  const channels: HostChannel[] = [], token = 'machine-observation-isolated-fixture-token'
  const machine = await compose(new MemoryStore(), [program(() => ({state: null, calls: [], consume: [],
    result: {status: 'completed', content: []}}))], 1)
  const host = new Host(machine, {token, limits: {calls: 1, steps: 2, concurrency: 1, timeout: 10000}}, new SystemClock(), () => channels)
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token}, fetch), abort = new AbortController()
  t.after(() => abort.abort())
  const stream = api.observeInfo(AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]))
  const first = (await stream.next()).value!
  assert.ok(!first.resources?.includes('new-channel'))
  channels.push({name: 'new-channel', read: async () => null, send: async () => null, async *subscribe() {yield null}})
  const updated = stream.next()
  const id = await machine.start('main', undefined, [], {calls: 1, steps: 2, concurrency: 1, deadline: Date.now() + 10000})
  const next = (await updated).value!
  assert.equal(next.machineId, first.machineId)
  assert.ok(next.revision > first.revision)
  assert.ok(next.resources?.includes('new-channel'))
  await machine.run(id)
  await stream.return(undefined)
})
