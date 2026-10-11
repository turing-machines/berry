import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import {BundleInstaller} from '../clients/app/src/bundle-installer.ts'
import type {Environment} from '../clients/app/src/platform/contracts.ts'
import {tool} from './helpers.ts'

const token = 'installer-controlled-token-at-least-32'
const content = (required = false) => buildComposition([{path: 'hello.md', content: `---
name: hello
description: A controlled installation witness.
language: javascript
${required ? 'tools: [echo]\n' : ''}---
export default () => "Ready"`}], 'hello', [], required ? ['echo'] : [])
const bundle = (required = false, agents = true) => packageBundle(content(required), {name: 'test/example', version: '1'}, agents ? {
  first: {title: 'First agent', description: 'First entry.', entry: 'hello'}, second: {title: 'Second agent', description: 'Second entry.', entry: 'hello'},
} : undefined)

test('installation observations cannot supply an unchosen permission to preparation', async t => {
  const code = new JavaScript()
  const machine = await compose(new MemoryStore(), [tool(() => {throw new Error('No tool execution is admitted')})], 1,
    {load: compositionLoader(new ModelCatalog([]), ['echo'], code)})
  const server = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 30000}}, new SystemClock())
  const values = new Map<string, string>()
  const form = new BundleInstaller(new Api({url: await server.listen(), token}, fetch), {
    identity: () => 'original-proposal', pickBundle: async () => ({name: 'permission.bundle', bytes: bundle(true)}),
    storage: {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}},
  }, machine.id, machine.generation)
  t.after(async () => {form.close(); await server.close(); await code.close()})
  await form.choose()
  const observed = form.snapshot()
  assert.equal(observed, form.snapshot())
  assert.ok(observed.proposal)
  Reflect.set(observed.proposal.permissions, '0', 'echo')
  await form.review()
  assert.match(form.snapshot().error ?? '', /Review each required permission/)
  assert.equal(form.snapshot().proposal?.review, undefined)
  assert.equal(machine.selections.length, 0)
  assert.equal(machine.executions.length, 0)
})

test('inspection explains receiving grants without accepting bindings, selecting or executing', async () => {
  const code = new JavaScript(), echo = tool(() => {throw new Error('Inspection must not execute')})
  const machine = await compose(new MemoryStore(), [echo], 1, {load: compositionLoader(new ModelCatalog([]), ['echo'], code)})
  try {
    const root = await machine.admit(bundle(true)), revision = machine.revision
    const view = await machine.inspectBundle(root)
    assert.equal(view.package.agents!.second!.title, 'Second agent')
    assert.deepEqual(view.permissions.map(item => [item.id, item.available]), [['echo', true]])
    assert.equal(machine.revision, revision); assert.equal(machine.installations.length, 0); assert.equal(machine.selections.length, 0); assert.equal(machine.executions.length, 0)
    await assert.rejects(machine.prepare(bundle(true), []), /not granted/)
    const prepared = await machine.prepare(bundle(true), ['echo'])
    assert.equal(machine.selections.length, 0)
    const review = await machine.reviewInstallation({id: 'chosen', version: 0, root: prepared})
    await machine.selectInstallation('another', 0, prepared)
    await assert.rejects(machine.updateInstallation({id: 'chosen', version: 0, root: prepared}, review.review), /review|changed|stale/i)
    assert.equal(machine.executions.length, 0)
  } finally {await machine.close()}
})

test('missing capabilities remain inspectable; library selection requests no executable access', async () => {
  const machine = await compose(new MemoryStore(), [], 1, {load: compositionLoader(new ModelCatalog([]), [], new JavaScript())})
  try {
    const missing = await machine.inspectBundle(await machine.admit(bundle(true)))
    assert.equal(missing.permissions[0]!.available, false); assert.match(missing.permissions[0]!.reason!, /echo/)
    const library = await machine.inspectBundle(await machine.admit(bundle(false, false)))
    assert.deepEqual(library.permissions, []); assert.equal(library.package.agents, undefined)
    const review = await machine.reviewInstallation({id: 'library', version: 0, root: library.root})
    await machine.updateInstallation({id: 'library', version: 0, root: library.root}, review.review)
    assert.equal(machine.installations.length, 0)
    assert.equal(machine.selections[0]!.root, library.root)
  } finally {await machine.close()}
})

test('a lost installation acknowledgement survives form reopening at the same ID without duplicate selection', async () => {
  const machine = await compose(new MemoryStore(), [], 1, {load: compositionLoader(new ModelCatalog([]), [], new JavaScript())})
  const server = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 30000}}, new SystemClock())
  const values = new Map<string, string>(), base = await server.listen()
  let writes = 0, loseRead = false
  const api = new Api({url: base, token}, async (url, init) => {
    if (loseRead && String(url).endsWith('/installations')) throw new Error('Controlled observation outage')
    const response = await fetch(url, init)
    if (String(url).includes('/installations/one-installation') && init?.body && String(init.body).includes('"review"')) {
      writes++; assert.equal(response.status, 200); loseRead = true; throw new TypeError('Controlled acknowledgement loss')
    }
    return response
  })
  const environment = {identity: () => 'one-installation', pickBundle: async () => ({name: 'example.bundle', bytes: bundle()}),
    storage: {read: async (key: string) => values.get(key) ?? null, write: async (key: string, value: string) => {values.set(key, value)}}} satisfies Pick<Environment, 'storage' | 'identity' | 'pickBundle'>
  const first = new BundleInstaller(api, environment, machine.id, machine.generation)
  try {
    await first.load(); await first.choose(); await first.review()
    assert.ok(first.snapshot().proposal?.review); assert.equal(machine.selections.length, 0)
    await first.confirm()
    assert.equal(first.snapshot().proposal?.uncertain, true); assert.equal(writes, 1); assert.equal(machine.selections.length, 1)
    first.close(); loseRead = false
    const second = new BundleInstaller(api, environment, machine.id, machine.generation)
    try {
      await second.load(); assert.equal(second.snapshot().installed, true)
      await second.confirm(); assert.equal(writes, 1); assert.equal(machine.selections.length, 1)
      assert.equal(machine.executions.length, 0)
    } finally {second.close()}
  } finally {first.close(); await server.close()}
})

test('reviewed unavailable access selects pending content and a reopened form observes its later preparation without another write', async t => {
  const code = new JavaScript(), store = new MemoryStore(), values = new Map<string, string>()
  let machine = await compose(store, [], 1, {load: compositionLoader(new ModelCatalog([]), ['echo'], code)})
  let server = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 30000}}, new SystemClock())
  t.after(async () => {await server.close(); await code.close()})
  let base = await server.listen(), writes = 0
  const connect = () => new Api({url: base, token}, async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).includes('/installations/deferred') && init?.body && String(init.body).includes('"review"')) {
      writes++; assert.equal(response.status, 200)
      throw new TypeError('Controlled acknowledgement loss')
    }
    return response
  })
  const environment = {identity: () => 'deferred', pickBundle: async () => ({name: 'pending.bundle', bytes: bundle(true)}),
    storage: {read: async (key: string) => values.get(key) ?? null, write: async (key: string, value: string) => {values.set(key, value)}}} satisfies Pick<Environment, 'storage' | 'identity' | 'pickBundle'>
  const first = new BundleInstaller(connect(), environment, machine.id, machine.generation)
  await first.load(); await first.choose(); await first.permission('echo'); await first.review()
  assert.deepEqual(first.snapshot().proposal!.review!.selection.permissions, ['echo'])
  assert.equal(first.snapshot().proposal!.prepared, undefined)
  assert.deepEqual(machine.installations, [])
  await first.confirm()
  assert.equal(first.snapshot().installed, true, 'The original selection is observed after losing its acknowledgement')
  assert.equal(machine.pendingInstallations.length, 1)
  assert.equal((await connect().info(new AbortController().signal)).pending![0]!.agents.length, 2)
  assert.equal(machine.executions.length, 0)
  first.close(); await server.close()
  machine = await compose(new MemoryStore(await Array.fromAsync(store.read())), [tool(async () => ({isError: false, content: 'Echo'}))], 1,
    {load: compositionLoader(new ModelCatalog([]), ['echo'], code)})
  await machine.prepareRequestedInstallations()
  server = new Host(machine, {token, limits: {calls: 4, steps: 8, concurrency: 1, timeout: 30000}}, new SystemClock())
  base = await server.listen()
  const second = new BundleInstaller(connect(), environment, machine.id, machine.generation)
  try {
    await second.load()
    assert.equal(second.snapshot().error, undefined)
    assert.equal(second.snapshot().installed, true)
    assert.equal(second.snapshot().proposal!.prepared, machine.selections[0]!.preparation)
    assert.equal(writes, 1)
    assert.equal(machine.executions.length, 0)
  } finally {second.close()}
})
