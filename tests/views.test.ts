import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Views, serviceHasView} from '../clients/app/src/views.ts'
import type {Service} from '../machine/services.ts'
import {resolveOffer} from '../clients/app/src/presentation.ts'

test('instance interface choices and a closed dock survive navigation and reload without rebinding', async () => {
  const saved = new Map<string, string>()
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, 'machine/1/window/views')
  const reference = {root: 'original', name: 'second', format: 'html', instanceId: 'a', scope: 'instance' as const}
  await Promise.all([views.open('a'), views.interface('a', {open: true, choice: {kind: 'offer', reference}}),
    views.interface('b', {open: true, choice: {kind: 'service', id: 'service-b'}})])
  await views.interface('a', {open: false, choice: {kind: 'offer', reference}})
  await views.close('a'); await views.open('a')
  const restored = new Views(storage, 'machine/1/window/views'); await restored.load()
  assert.deepEqual(restored.snapshot().interfaces, {a: {open: false, choice: {kind: 'offer', reference}}, b: {open: true, choice: {kind: 'service', id: 'service-b'}}})
  assert.equal(resolveOffer([{...reference, root: 'replacement', available: true, title: 'Same name', fallback: ''}], reference), undefined)
  const reset = new Views(storage, 'machine/2/window/views'); await reset.load()
  assert.equal(reset.snapshot().interfaces, undefined, 'Reset generation never adopts old instance preferences')
})

test('service views follow owner observations despite retained open preferences', async () => {
  const views = new Views({read: async () => JSON.stringify({opened: ['site'], closed: []}), write: async () => {}}, 'views')
  await views.load()
  const visible = (status: Service['status']) => views.snapshot().opened.filter(id => serviceHasView({status}) && id === 'site')
  for (const status of ['starting', 'running', 'unknown'] as const) assert.deepEqual(visible(status), ['site'])
  for (const status of ['stopped', 'completed', 'failed'] as const) assert.deepEqual(visible(status), [])
  assert.deepEqual(views.snapshot().opened, ['site'], 'Projection does not invent another service lifecycle or mutate user preferences')
})

test('agent dock placement is retained in the existing view owner and scoped to machine generation', async () => {
  const saved = new Map<string, string>(), storage = {read: async (key: string) => saved.get(key) ?? null,
    write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, 'machine/1/main/views')
  await views.interface('source', {open: false, companion: 'original-recipient'})
  const restored = new Views(storage, 'machine/1/main/views'); await restored.load()
  assert.deepEqual(restored.snapshot().interfaces?.source, {open: false, companion: 'original-recipient'})
  const other = new Views(storage, 'machine/2/main/views'); await other.load()
  assert.equal(other.snapshot().interfaces, undefined)
  await restored.interface('source', {open: false})
  const closed = new Views(storage, 'machine/1/main/views'); await closed.load()
  assert.deepEqual(closed.snapshot().interfaces?.source, {open: false})
})

test('view preferences serialize closes/reopens and survive reload independently of machine work', async () => {
  const saved = new Map<string, string>(), pending = Promise.withResolvers<void>()
  let writes = 0
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {
    if (++writes === 1) await pending.promise
    saved.set(key, value)
  }}
  const views = new Views(storage, 'machine/generation/views')
  await views.load()
  const close = views.close('instance'), reopen = views.open('instance'), second = views.close('service')
  pending.resolve()
  await Promise.all([close, reopen, second])
  assert.deepEqual(views.snapshot().closed, ['service'])
  const restored = new Views(storage, 'machine/generation/views')
  await restored.load()
  assert.deepEqual(restored.snapshot().closed, ['service'])
  assert.deepEqual(restored.snapshot().opened, ['instance'])
  const other = new Views(storage, 'other-machine/generation/views')
  await other.load()
  assert.deepEqual(other.snapshot().closed, [])
  assert.equal(writes, 3, 'loading view preferences writes no machine or client state')
})

test('a failed view write retains the acknowledged preference and reports failure', async () => {
  let fails = true
  const views = new Views({read: async () => '["service"]', write: async () => {
    if (fails) throw new Error('Storage unavailable')
  }}, 'views')
  await views.load()
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, ['service'])
  assert.equal(views.snapshot().error, 'Storage unavailable')
  fails = false
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, [])
  assert.equal(views.snapshot().error, undefined)
})

test('live discovery migrates closed preferences and retains opened views after activity finishes', async () => {
  let saved = '["closed-instance"]', writes = 0
  const storage = {read: async () => saved, write: async (_key: string, value: string) => {saved = value; writes++}}
  const views = new Views(storage, 'views')
  await views.load()
  assert.deepEqual(views.snapshot().opened, [])
  await views.observe(['closed-instance', 'running-instance'])
  assert.deepEqual(views.snapshot().closed, ['closed-instance'])
  assert.deepEqual(views.snapshot().opened, ['running-instance'])
  await views.observe([])
  assert.equal(writes, 1, 'Completion is not a presentation mutation')
  const reopened = new Views(storage, 'views')
  await reopened.load()
  assert.deepEqual(reopened.snapshot().opened, ['running-instance'])
  await reopened.close('running-instance')
  await reopened.observe(['running-instance'])
  assert.deepEqual(reopened.snapshot().opened, [])
  await reopened.open('earlier-result')
  assert.deepEqual(reopened.snapshot().opened, ['earlier-result'])
  assert.equal(writes, 3)
})
