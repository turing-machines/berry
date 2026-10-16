import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services} from '../machine/services.ts'
import {State} from '../machine/history/state.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
const clock = new SystemClock()

test('closing while reading retained intent does not restore a resource afterward', async t => {
  const history = await History.open(new MemoryStore(), () => 'retained-opening')
  const state = new State(history), entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let starts = 0
  const driver = {name: 'process', version: 'original', recover: async () => ({stopped: {reason: 'Original fixture runtime ended'}}), validate: async () => {},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}
  const first = new Services(state, [driver], clock)
  await first.start('Worker', 'process', {}, 'one')
  await first.close()
  const revision = history.revision
  const services = new Services({get: async (...args) => {
    const result = await state.get(...args)
    entered.resolve(); await finish.promise
    return result
  }, set: state.set.bind(state)}, [driver], clock)
  const opening = services.open()
  void opening.catch(() => {})
  t.after(async () => {finish.resolve(); await opening.catch(() => {}); await services.close().catch(() => {}); await history.close()})
  await entered.promise
  const closing = services.close()
  void closing.catch(() => {})
  finish.resolve()
  await Promise.all([opening, closing])
  assert.equal(starts, 1, 'Only the original already-stopped service ran')
  assert.equal(history.revision, revision, 'Withdrawing a read cannot rewrite saved service intent')
  assert.equal((services.observe('one') as {status: string}).status, 'stopped')
})

for (const fails of [false, true]) test(`shutdown also owns a retained stop recovery with ${fails ? 'uncertain' : 'confirmed'} cleanup`, async t => {
  const store = new MemoryStore(), original = await History.open(store, () => 'revoked')
  const first = new Services(new State(original), [{name: 'process', version: 'original',
    validate: async () => {}, start: async () => ({read: () => null, close: async () => {throw new Error('Lost stop acknowledgement')}})}], clock)
  const record = await first.start('Worker', 'process', {}, 'one')
  await assert.rejects(first.stop(record.id), /Lost stop acknowledgement/)
  await assert.rejects(first.close(), /cleanup is unconfirmed/)
  const saved = await Array.fromAsync(store.read())
  await original.close()
  const history = await History.open(new MemoryStore(saved), () => 'unused')
  const entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {}, start: async () => {throw new Error('Recovery must not start a replacement')},
    recover: async (id, _configuration, signal, desired) => {
      assert.equal(id, record.id); assert.equal(desired, 'stopped')
      entered.resolve(signal); await finish.promise
      return {read: () => null, close: async () => {closes++; if (fails) throw new Error('Recovery cleanup unconfirmed')}}
    }}], clock)
  const opening = services.open()
  void opening.catch(() => {})
  t.after(async () => {finish.resolve(); await opening.catch(() => {}); await services.close().catch(() => {}); await history.close()})
  const signal = await entered.promise
  const closing = services.close()
  void closing.catch(() => {})
  assert.equal(signal.aborted, true)
  finish.resolve()
  await opening
  if (fails) await assert.rejects(closing, /cleanup is unconfirmed/)
  else await closing
  assert.equal(closes, 1)
  assert.equal((services.observe('one') as {status: string}).status, fails ? 'unknown' : 'stopped')
})

test('admitted service use retains its original callable surface and one uncertain release', async t => {
  const history = await History.open(new MemoryStore(), () => 'captured-use')
  let original = 0, replacement = 0
  const handle = {read: () => 'original', close: async (): Promise<void> => {original++; throw new Error('Original release unconfirmed')}}
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {}, start: async () => handle}], clock)
  t.after(async () => {await services.close().catch(() => {}); await history.close()})
  const accepted = await services.start('Worker', 'process', {}, 'one')
  handle.read = () => 'replacement'
  handle.close = async () => {replacement++}
  assert.equal(await services.read(accepted.id), 'original')
  await assert.rejects(services.stop(accepted.id), /Original release unconfirmed/)
  await assert.rejects(services.stop(accepted.id), /Original release unconfirmed/)
  await assert.rejects(services.close(), /cleanup is unconfirmed/)
  assert.equal(original, 1)
  assert.equal(replacement, 0)
  assert.equal((services.observe('one') as {status: string}).status, 'unknown')
})

test('a late resource with failed cleanup remains owned and is never released twice', async t => {
  const history = await History.open(new MemoryStore(), () => 'late-cleanup')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {}, start: async () => {
      entered.resolve(); await finish.promise
      return {read: () => null, close: async () => {closes++; throw new Error('Late cleanup unconfirmed')}}
    }}], clock)
  const opening = services.start('Worker', 'process', {}, 'one')
  void opening.catch(() => {})
  t.after(async () => {finish.resolve(); await opening.catch(() => {}); await services.close().catch(() => {}); await history.close()})
  await entered.promise
  const closing = services.close()
  void closing.catch(() => {})
  finish.resolve()
  await assert.rejects(opening, /construction and cleanup are unconfirmed/)
  await assert.rejects(closing, /cleanup is unconfirmed/)
  await assert.rejects(services.close(), /cleanup is unconfirmed/)
  assert.equal(closes, 1)
  assert.equal((services.observe('one') as {status: string}).status, 'unknown')
})

test('shutdown withdraws a service opening before joining it and never publishes the late handle', async t => {
  const history = await History.open(new MemoryStore(), () => 'opening')
  const state = new State(history), entered = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>()
  const statuses: string[] = []
  let closes = 0
  const services = new Services({get: state.get.bind(state), set: async (...args) => {
    const result = await state.set(...args)
    statuses.push(...(result.value as {status: string}[]).map(record => record.status))
    return result
  }}, [{name: 'process', version: 'original', validate: async () => {},
    start: async (_id, _configuration, signal) => {
      entered.resolve(signal); await finish.promise
      return {read: () => null, close: async () => {closes++}}
    }}], clock)
  const opening = services.start('Worker', 'process', {}, 'one')
  void opening.catch(() => {})
  t.after(async () => {finish.resolve(); await opening.catch(() => {}); await services.close().catch(() => {}); await history.close()})
  const signal = await entered.promise
  const closing = services.close()
  void closing.catch(() => {})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(signal.aborted, true, 'Opening must receive withdrawal before shutdown waits for its result')
  finish.resolve()
  const result = await opening
  await closing
  assert.equal(result.status, 'stopped')
  assert.equal(closes, 1)
  assert.equal(statuses.includes('running'), false, 'A handle arriving after withdrawal was never published as running')
  assert.equal((services.observe('one') as {status: string}).status, 'stopped')
})

test('shutdown during service validation prevents a later new dispatch', async t => {
  const history = await History.open(new MemoryStore(), () => 'validation')
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let starts = 0
  const services = new Services(new State(history), [{name: 'process', version: 'original',
    validate: async () => {entered.resolve(); await finish.promise},
    start: async () => {starts++; return {read: () => null, close: async () => {}}}}], clock)
  const opening = services.start('Worker', 'process', {}, 'one')
  void opening.catch(() => {})
  t.after(async () => {finish.resolve(); await opening.catch(() => {}); await services.close().catch(() => {}); await history.close()})
  await entered.promise
  const closing = services.close()
  void closing.catch(() => {})
  finish.resolve()
  await Promise.allSettled([opening, closing])
  assert.equal(starts, 0, 'Validation cannot publish permission for a new start after its host lifetime ended')
  assert.equal(services.observe('one'), undefined, 'No start intent was accepted after the closing boundary')
})
