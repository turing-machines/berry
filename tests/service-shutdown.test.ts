import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services} from '../machine/services.ts'
import {State} from '../machine/history/state.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

for (const fails of [false, true]) test(`service shutdown joins every caller and retains ${fails ? 'unknown cleanup' : 'confirmed cleanup'}`, async t => {
  const history = await History.open(new MemoryStore(), () => 'shutdown')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {}, start: async () => ({read: () => null, close: async () => {
      closes++; entered.resolve(); await finish.promise; if (fails) throw new Error('Original cleanup is uncertain')
    }})}], clock)
  t.after(async () => {finish.resolve(); await services.close().catch(() => {}); await history.close()})
  await services.start('Worker', 'process', {}, 'one')
  const first = services.close(); first.catch(() => {})
  await entered.promise
  let settled = false
  const second = services.close(); second.catch(() => {})
  void second.then(() => {settled = true}, () => {settled = true})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'Closing is still owned until the original driver releases its resource')
  finish.resolve()
  if (fails) {
    for (const result of [first, second, services.close()]) await assert.rejects(result, /cleanup/i)
    assert.equal((services.observe('one') as {status: string}).status, 'unknown')
    const retained = await new State(history).get('machine.services', 'entries')
    assert.equal((retained.value as {status: string}[])[0]!.status, 'unknown')
  } else {
    await Promise.all([first, second, services.close()])
    assert.equal((services.observe('one') as {status: string}).status, 'stopped')
  }
  assert.equal(closes, 1)
})
