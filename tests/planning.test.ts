import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {test, type TestContext} from 'node:test'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {fileTransfers} from '../adapters/workspace/retained-files.ts'
import {packageLimits} from '../host/package-limits.ts'
import {RuntimeHost} from '../host/runtime-host.ts'
import type {Value} from '../runtime/memory/value.ts'
import {isObject} from '../utils/object.ts'
import {generationBinding} from './fixtures/generation-binding.ts'

async function planning(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'berry-planning-'))
  const resources = new AsyncDisposableStack()
  t.after(() => resources.disposeAsync())
  resources.defer(() => rm(dir, {recursive: true, force: true}))
  const folder = join(dir, 'workspace')
  await mkdir(folder)
  const workspace = new Workspace(folder)
  resources.defer(() => workspace.close())
  const host = await RuntimeHost.open({
    id: 'planning', stateDir: join(dir, 'state'), database: join(dir, 'history.sqlite'),
    bindings: [...fileTransfers(workspace, packageLimits).values()],
    generation: generationBinding(async () => assert.fail('A data operation must not invoke a planner')),
  }, t.signal)
  resources.defer(() => host.close())
  return async (entry: string, input: Value) => {
    const session = await host.startPackageSession({kind: 'dir', path: resolve('packages/planning')}, input, {entry, signal: t.signal})
    const result = await session.wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    assert.ok(isObject(result.value))
    return result.value
  }
}

test('A shared plan survives a handoff, conflicting revisions and a change of scope without losing its evidence', async t => {
  const run = await planning(t), plan = 'library'
  assert.equal((await run('plan_read', {plan})).revision, 0)
  const items = [
    {id: 'open', text: 'Open the reading room'},
    {id: 'shelves', parent: 'open', text: 'Install shelves', status: 'done', evidence: ['receipt 315']},
    {id: 'stock', parent: 'open', text: 'Stock the shelves', links: [{relation: 'requires', to: 'shelves'}]},
  ]
  await run('plan_edit', {plan, base: 0, items})
  const assign = (owner: string) => run('plan_edit', {plan, base: 1, items: [{id: 'shelves', owner}]})
  const results = await Promise.all([assign('Ann'), assign('Bob')])
  assert.deepEqual(results.map(r => r.committed).sort(), [false, true])
  assert.ok(results.every(r => r.revision === 2))
  const winner = results[0]!.committed ? 'Ann' : 'Bob'
  await assert.rejects(run('plan_edit', {plan, base: 2, items: [{id: 'open', parent: 'stock'}]}), /cycle/)
  await assert.rejects(run('plan_edit', {plan, base: 2, remove: ['shelves']}), /link target/)
  const revised = await run('plan_edit', {plan, base: 2, reason: 'Safety inspection', items: [
    {id: 'shelves', status: 'needs repair', parent: null}, {id: 'stock', links: null},
  ]})
  assert.equal(revised.revision, 3)
  const changed = await run('plan_read', {plan, since: 2, ids: ['shelves'], linked: true})
  assert.deepEqual(changed.items, [
    {id: 'shelves', text: 'Install shelves', owner: winner, status: 'needs repair', evidence: ['receipt 315'], change: 'changed'},
    {id: 'stock', parent: 'open', text: 'Stock the shelves', change: 'changed'},
  ])
  await run('plan_edit', {plan, base: 3, replace: true, items: [{id: 'digital', text: 'Open online'}]})
  const delta = await run('plan_read', {plan, since: 3, ids: ['open']})
  assert.deepEqual(delta.changes, {added: 0, changed: 0, removed: 2})
  assert.deepEqual(delta.statuses, [])
  assert.deepEqual(delta.items, [
    {id: 'open', text: 'Open the reading room', change: 'removed'},
    {id: 'stock', parent: 'open', text: 'Stock the shelves', change: 'removed'},
  ])
  assert.deepEqual((await run('plan_read', {plan, revision: 1})).items, items)
})

test('A deep hierarchy can be paged and revisited at one revision without automatic status changes', async t => {
  const run = await planning(t), plan = 'archive'
  const items = Array.from({length: 12000}, (_, i) =>
    ({id: String(i), text: 'Volume ' + i, status: i ? 'draft' : 'accepted', ...(i && {parent: String(i - 1)})})).reverse()
  await run('plan_edit', {plan, base: 0, items})
  const request = {plan, ids: ['0'], status: 'draft', limit: 3}
  const first = await run('plan_read', request)
  assert.equal(first.matches, items.length - 1)
  await run('plan_edit', {plan, base: 1, items: [{id: '1', parent: null}]})
  assert.ok(typeof first.revision === 'number' && typeof first.next === 'number')
  const second = await run('plan_read', {...request, revision: first.revision, offset: first.next})
  assert.deepEqual(first.items, items.slice(0, 3))
  assert.deepEqual(second.items, items.slice(3, 6))
  const current = await run('plan_read', {plan, ids: ['0'], view: 'summary'})
  assert.deepEqual(current.statuses, [{status: 'accepted', count: 1}])
})
