import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Development, developmentAccess, developmentNames} from '../composition/development.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {buildComposition} from '../native/build.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {setup, limits as testLimits} from './helpers.ts'
import type {MachineComponents} from '../composition/component-bindings.ts'

const allowance = {calls: 16, steps: 40, concurrency: 2, timeout: 30000}
const limits = () => ({calls: 16, steps: 40, concurrency: 2, deadline: Date.now() + 30000})
const runtime = new JavaScript()
const catalog = new ModelCatalog([])
const tool = (id: string, version = '1'): Binding => ({id, version, tool: {
  definition: {name: id, description: 'Controlled supplier'}, execute: async () => ({isError: false, content: version}),
}})
const child = buildComposition([{path: 'child.md', content: '---\nname: child\ndescription: A finite child\nlanguage: javascript\n---\nexport default () => "child"'}], 'child')
const developer = buildComposition([{path: 'developer.md', content: `---
name: developer
description: Exercise retained delegation
language: javascript
tools: [machine.package.prepare]
---
export default async (input, tools) => tools["machine.package.prepare"](input)`}], 'developer', [], ["machine.package.prepare"])

test('exact Targets coexist without changing current lookup or falling back to another version', () => {
  const current = tool('supplier', '2'), old = tool('supplier', '1')
  const bindings = new Bindings([current])
  assert.throws(() => bindings.prepare([old]), /cannot change/)
  bindings.prepare([old], true)()
  assert.deepEqual(bindings.get('supplier')!.target, targetOf(current))
  assert.deepEqual(bindings.get(targetOf(old))!.target, targetOf(old))
  assert.equal(bindings.get(targetOf(tool('supplier', 'missing'))), undefined)
  assert.deepEqual(bindings.implementations.map(targetOf), [targetOf(current)])
})

for (const captured of [false, true]) test(captured
  ? 'captured developers retain exact delegation through supplier activation, loss and revocation'
  : 'missing constructor inputs cannot be inferred from current supplier availability', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-binding-upgrade-'))
  const store = join(directory, 'machine.sqlite'), ceiling = ['base.read', 'future.read', ...developmentNames]
  const base = tool('base.read'), future = tool('future.read')
  let machine = await compose(store, async machine => {
    const owner = new Development(developmentAccess(machine), ['base.read'], allowance, new SystemClock())
    if (captured) await owner.retain(machine)
    return [base, ...owner.bindings]
  }, 2,
  {load: compositionLoader(catalog, ceiling, runtime)})
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  await new MachinePermissions(machine.state!).initialize(ceiling)
  const content = await machine.admit(child)
  const original = await machine.prepare(developer, ["machine.package.prepare"])
  const id = await machine.invoke(original, 'developer', {root: content, permissions: ['base.read']}, limits())
  assert.equal((await machine.run(id)).status, 'completed')
  const before = machine.inspect(id), preparation = machine.installations.find(item => item.root === original)!.installation
  const oldTarget = preparation.bindings.find(target => target.id === "machine.package.prepare")!
  if (!captured) await assert.rejects(machine.value(oldTarget.version), /Unknown value/)
  await machine.close()

  const file = join(directory, 'assembly.yaml')
  await writeFile(file, stringify({packages: {}, capabilities: developmentNames, entry: null, permissions: ceiling, limits: allowance}))
  const bytes = await buildAssembly(file)
  let ready = false
  const host: MachineComponents = {
    managed: true,
    async bind(owner) {await new MachinePermissions(owner.state!).initialize(ceiling); return ready ? [base, future] : [base]},
    permissions: () => selected,
  }
  let selected: readonly string[] = ceiling
  const open = async () => {
    machine = (await openAssembly(store, bytes, host, {}, async () => {throw Error('No network in this witness')}, runtime)).machine
  }
  await open()
  if (!captured) {
    assert.equal(machine.installations.find(item => item.root === original)!.available, false)
    await assert.rejects(machine.value(oldTarget.version), /Unknown value/, 'Opening cannot manufacture missing captured inputs')
    assert.deepEqual(machine.inspect(id), before)
    assert.deepEqual(machine.installations.find(item => item.root === original)!.installation, preparation)
    return
  }
  assert.ok(machine.installations.find(item => item.root === original)!.available)
  assert.deepEqual(await machine.value(oldTarget.version), {
    implementation: 'development-v1', grants: ['base.read'], limits: allowance, defaults: ['base.read'],
  })
  const currentTarget = machine.targets.find(target => target.id === "machine.package.prepare")!
  assert.notDeepEqual(currentTarget, oldTarget)
  assert.ok(machine.hasTarget(oldTarget))
  await machine.close()

  ready = true
  await open()
  assert.deepEqual(machine.installations.find(item => item.root === original)!.installation, preparation)
  assert.deepEqual(machine.inspect(id), before, 'Original execution and results remain byte-equivalent')
  assert.deepEqual(machine.targets.find(target => target.id === "machine.package.prepare"), currentTarget)
  const denied = await machine.invoke(original, 'developer', {root: content, permissions: ['future.read']}, limits())
  assert.match(JSON.stringify(await machine.run(denied)), /exceed the development grant/)
  assert.deepEqual(machine.inspect(denied).calls[0]!.target, oldTarget, 'Native code must dispatch the exact accepted version')
  const fresh = await machine.prepare(developer, ["machine.package.prepare"])
  assert.notEqual(fresh, original)
  const accepted = await machine.invoke(fresh, 'developer', {root: content, permissions: ['future.read']}, limits())
  assert.equal((await machine.run(accepted)).status, 'completed')
  assert.deepEqual(machine.inspect(accepted).calls[0]!.target, currentTarget)
  await machine.close()

  ready = false
  await open()
  assert.ok(machine.installations.find(item => item.root === original)!.available)
  assert.ok(machine.installations.find(item => item.root === fresh)!.available)
  assert.deepEqual(machine.inspect(id), before)
  assert.deepEqual(machine.targets.find(target => target.id === "machine.package.prepare"), currentTarget)
  await machine.close()

  selected = ceiling.filter(id => id !== 'base.read')
  await open()
  assert.equal(machine.installations.find(item => item.root === original)!.available, false, 'Captured authority cannot bypass revocation')
  assert.equal(machine.hasTarget(oldTarget), false)
  assert.deepEqual(machine.inspect(id), before)
})


test('an exact call cannot fall back or grant itself authority, while a current name selects current code', async t => {
  const old = tool('supplier', '1'), current = tool('supplier', '2')
  const entry: Binding = {id: 'entry', version: '1', definition: {name: 'entry', description: 'Dispatch exact or selected Tool'},
    step: ({state, input, results}) => state === null
      ? {state: true, consume: [], calls: [{target: input as ReturnType<typeof targetOf>}]}
      : {state: true, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome}}
  const f = await setup([entry, current])
  t.after(() => f.control.close())
  f.bindings.prepare([old], true)()
  const run = async (target: string | ReturnType<typeof targetOf>, permissions = ['supplier']) => {
    const id = await f.control.start('entry', target, permissions, testLimits)
    return f.control.run(id)
  }
  assert.deepEqual(await run(targetOf(old)), {status: 'completed', content: '1'})
  assert.deepEqual(await run('supplier'), {status: 'completed', content: '2'})
  assert.equal((await run(targetOf(tool('supplier', 'absent')))).status, 'failed')
  assert.equal((await run(targetOf(old), [])).status, 'failed')
})

test('withdrawal preserves each accepted missing Tool version without selecting another preparation version', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-missing-binding-versions-')), store = join(directory, 'history.sqlite')
  const source = buildComposition([{path: 'use.md', content: '---\nname: use\ndescription: Optional supplier\nlanguage: javascript\ntools: [supplier]\n---\nexport default async (input, tools) => input ? tools.supplier({}) : "available branch"'}], 'use', [], ['supplier'])
  const load = compositionLoader(catalog, ['supplier'], runtime)
  let machine = await compose(store, [tool('supplier', '1')], 1, {load})
  t.after(async () => {await machine.close(); await rm(directory, {recursive: true, force: true})})
  const first = await machine.prepare(source, ['supplier'])
  await machine.close()
  machine = await compose(store, [tool('supplier', '2')], 1, {load})
  assert.equal(machine.installations.find(item => item.root === first)!.available, false)
  const second = await machine.prepare(source, ['supplier'])
  await machine.close()
  machine = await compose(store, [], 1, {load})
  for (const root of [first, second]) {
    assert.ok(machine.installations.find(item => item.root === root)!.available)
    const id = await machine.invoke(root, 'use', false, limits())
    assert.deepEqual(await machine.run(id), {status: 'completed', content: 'available branch'})
    const refused = await machine.invoke(root, 'use', true, limits())
    assert.match(JSON.stringify(await machine.run(refused)), /resource_unavailable/)
    const expected = machine.installations.find(item => item.root === root)!.installation.bindings.find(target => target.id === 'supplier')!
    assert.deepEqual(machine.inspect(refused).calls[0]!.target, expected)
  }
})
