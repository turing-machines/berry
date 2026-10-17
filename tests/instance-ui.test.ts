import {instanceTools} from '../composition/instance.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { instanceUIFixture } from './fixtures/instance-ui.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { buildComposition } from '../native/build.ts'
import { Surfaces } from '../machine/ui/surfaces.ts'
import {packageBundle} from '../machine/package.ts'

test('instance discovery includes shared associated interfaces without inventing instance attachment', async t => {
  const f=await instanceUIFixture();t.after(f.close)
  const selected = await f.ui.offers()
  const {scope,...shared}=f.offer
  assert.equal(scope,'instance')
  const root=await f.machine.prepare(buildComposition(f.sources,'notebook',['save','read_notes'],
    ["machine.instance.read","machine.state.read","machine.state.write"],[],f.resources,[{...shared,actions:[]},
      {name:'unrelated',title:'Unrelated',fallback:'Standalone content',format:'html',index:'file:///index.html',actions:[]}]),f.grants)
  const id=await f.machine.invoke(root,'notebook',undefined,{calls:32,steps:96,concurrency:2,deadline:Date.now()+60000})
  assert.deepEqual(await f.ui.offers(),selected,'Instance discovery must not change selected membership')
  assert.equal(selected.some(offer => offer.root === root), false)
  const offers=await f.ui.instanceOffers(id)
  assert.equal(offers.length,1);assert.equal(offers[0]!.root,root)
  assert.equal('instanceId' in offers[0]!,false);assert.equal('scope' in offers[0]!,false)
  const publication=await f.ui.launch(root,shared.name,'shared')
  assert.equal((await f.ui.surfaces.resolve(publication)).instanceId,undefined)
  await assert.rejects(f.ui.launch(root,shared.name,'wrong-attachment',undefined,id),/instance scope/)
  assert.equal(f.requests.length,0)
})

test('two instances share conversation/UI handlers while keeping explicit data keys and exact attachment distinct', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const a = await f.start('a'), b = await f.start('b')
  const count = f.machine.executions.length
  const aOffers = await f.ui.instanceOffers(a), bOffers = await f.ui.instanceOffers(b)
  assert.equal(aOffers[0]!.instanceId, a); assert.equal(bOffers[0]!.instanceId, b)
  const first = await f.ui.launch(f.root, 'notes', 'launcher', undefined, a)
  const second = await f.ui.launch(f.root, 'notes', 'launcher', undefined, b)
  assert.notEqual(first.surface, second.surface)
  assert.equal((await f.ui.surfaces.resolve(first)).instanceId, a)
  assert.equal(f.machine.executions.length, count); assert.equal(f.requests.length, 0, 'Discovery and opening perform no inference')
  const saved = await f.ui.surfaces.accept(first, 'save', {note: 'from graphics A'}, 'save')
  assert.equal((await f.machine.run(saved.executionId!)).status, 'completed')
  assert.match(String(await f.chat(a, 'load', 'read-a')), /from graphics A/)
  assert.match(String(await f.chat(b, 'save: from conversation B', 'write-b')), /from conversation B/)
  const readB = await f.ui.surfaces.accept(second, 'load', {}, 'read-b')
  assert.deepEqual((await f.machine.run(readB.executionId!)).content, await f.machine.state!.get('user', `notes:${b}`))
  assert.deepEqual((await f.machine.state!.get('user', `notes:${a}`)).value, ['from graphics A'])
  assert.deepEqual((await f.machine.state!.get('user', `notes:${b}`)).value, ['from conversation B'])
  assert.match(String(await f.chat(a, 'save: after continuation A', 'write-a')), /after continuation A/)
  assert.notEqual(f.machine.queries.latest(a), a)
  assert.deepEqual((await f.machine.state!.get('user', `notes:${a}`)).value, ['from graphics A', 'after continuation A'])
  assert.deepEqual(await f.ui.launch(f.root, 'notes', 'launcher', undefined, a), first)
  assert.ok(f.machine.inspect(saved.executionId!).calls.some(call => call.target?.definition.name === "machine.instance.read"))
})

test('attachment survives selection replacement/restart without switching handlers or requiring selected membership', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const id = await f.start('old')
  const source = await f.ui.launch(f.root, 'notes', 'launcher', undefined, id)
  const initial = await f.ui.surfaces.resolve(source)
  const selection = f.machine.selections.find(item => item.id === 'notebook')!
  const revised = await f.machine.prepare(packageBundle(buildComposition(f.sources, 'notebook', ['save', 'read_notes'], ["machine.instance.read", "machine.state.read", "machine.state.write"], [], f.resources,
    [{...f.offer, title: 'Changed instance notes'}]), {name:'test/notebook',version:'2'}, f.machine.installations.find(item => item.root === f.root)!.agents), f.grants)
  await f.machine.selectInstallation('notebook', selection.version, revised)
  assert.equal((await f.ui.offers())[0]!.root, revised)
  assert.equal((await f.ui.instanceOffers(id))[0]!.root, f.root)
  await assert.rejects(f.ui.launch(revised, 'notes', 'new', undefined, id), /exact instance binding/)
  const interaction = await f.ui.surfaces.accept(source, 'save', {note: 'old binding'}, 'old-save')
  await f.machine.run(interaction.executionId!)
  await f.close()
  const reopened = await instanceUIFixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(reopened.close)
  assert.deepEqual(await reopened.ui.surfaces.resolve(source), initial)
  assert.deepEqual(await reopened.ui.launch(f.root, 'notes', 'launcher', undefined, id), source)
  assert.equal((await reopened.ui.instanceOffers(id))[0]!.root, f.root)
  assert.equal((await reopened.ui.surfaces.accept(source, 'save', {note: 'old binding'}, 'old-save')).executionId, interaction.executionId)
  assert.match(String(await reopened.chat(id, 'load', 'after-restart')), /old binding/)
  assert.deepEqual((await reopened.machine.state!.get('user', `notes:${id}`)).value, ['old binding'])
})

test('metadata-only releases keep each instance interface on its exact opening preparation', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const oldInstance = await f.start('original-metadata')
  const original = f.machine.installations.find(item => item.root === f.root)!
  const revised = await f.machine.prepare(packageBundle(await f.machine.export(original.installation.composition.$ref),
    {name: 'test/notebook', version: '2'}, {notebook: {...original.agents.notebook!, title: 'Renamed Notebook'}}), f.grants)
  const selection = f.machine.selections.find(item => item.id === 'notebook')!
  await f.machine.selectInstallation('notebook', selection.version, revised)
  const newInstance = await f.start('revised-metadata')
  assert.deepEqual(f.machine.inspect(newInstance).target, f.machine.inspect(oldInstance).target,
    'The releases deliberately share every execution binding')
  assert.deepEqual((await f.ui.instanceOffers(oldInstance)).map(item => item.root), [f.root])
  assert.deepEqual((await f.ui.instanceOffers(newInstance)).map(item => item.root), [revised])
  const before = f.machine.revision
  await assert.rejects(f.ui.launch(revised, 'notes', 'wrong-new-release', undefined, oldInstance), /exact instance/)
  await assert.rejects(f.ui.launch(f.root, 'notes', 'wrong-old-release', undefined, newInstance), /exact instance/)
  assert.equal(f.machine.revision, before, 'A mismatched preparation cannot publish a surface or accept work')
  const oldSurface = await f.ui.launch(f.root, 'notes', 'original', undefined, oldInstance)
  const newSurface = await f.ui.launch(revised, 'notes', 'revised', undefined, newInstance)
  await f.machine.selectInstallation('notebook', f.machine.selections.find(item => item.id === 'notebook')!.version, null)
  await f.close()
  const reopened = await instanceUIFixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(reopened.close)
  assert.deepEqual(await reopened.ui.offers(), [])
  assert.deepEqual((await reopened.ui.instanceOffers(oldInstance)).map(item => item.root), [f.root])
  assert.deepEqual((await reopened.ui.instanceOffers(newInstance)).map(item => item.root), [revised])
  assert.deepEqual(await reopened.ui.launch(f.root, 'notes', 'original', undefined, oldInstance), oldSurface)
  assert.deepEqual(await reopened.ui.launch(revised, 'notes', 'revised', undefined, newInstance), newSurface)
  assert.equal(f.requests.length + reopened.requests.length, 0, 'Interface provenance never invokes the model')
})

test('instance context returns the opened preparation and omits an ambiguous technical preparation', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const original = f.machine.installations.find(item => item.root === f.root)!
  const revised = await f.machine.prepare(packageBundle(await f.machine.export(original.installation.composition.$ref),
    {name: 'test/notebook', version: '2'}, {notebook: {...original.agents.notebook!, title: 'Renamed Notebook'}}), f.grants)
  await f.machine.selectInstallation('notebook', f.machine.selections.find(item => item.id === 'notebook')!.version, revised)
  const declared = await f.start('declared-preparation')
  const technical = await f.machine.invoke(revised, 'notebook', undefined,
    {calls: 32, steps: 96, concurrency: 2, deadline: Date.now() + 60000})
  const contexts = (id: string) => Promise.all(f.machine.executions.filter(execution => execution.rootId === id)
    .flatMap(execution => execution.calls).filter(call => call.target?.definition.name === "machine.instance.read")
    .map(async call => (await f.machine.outcome(call.outcome!)).content))
  await f.chat(declared, 'load', 'declared-context')
  await f.chat(technical, 'load', 'technical-context')
  assert.deepEqual(await contexts(declared), [{instanceId: declared, opening: 'instance', preparation: revised}])
  assert.deepEqual(await contexts(technical), [{instanceId: technical, opening: 'startup'}],
    'Matching executable bindings alone cannot identify one of two package preparations')
})

test('missing/wrong instance, continuation/child identity and mutable attachment are refused', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const {entry: omittedEntry, ...missingEntry} = f.offer
  assert.ok(omittedEntry)
  assert.throws(() => buildComposition([], null, [], [], [], f.resources, [missingEntry]), /Invalid/)
  await assert.rejects(f.ui.launch(f.root, 'notes', 'missing'), /instance scope/)
  const a = await f.start('a'), b = await f.start('b')
  const source = await f.ui.launch(f.root, 'notes', 'one', undefined, a), publication = await f.ui.surfaces.resolve(source)
  await assert.rejects(f.ui.surfaces.publish(publication.owner, 'move', {...publication, instanceId: b}, source), /cannot change/)
  await f.chat(a, 'load', 'first')
  const child = f.machine.inspect(a).calls.find(call => call.childId)?.childId
  assert.ok(child)
  await assert.rejects(f.ui.launch(f.root, 'notes', 'child', undefined, child), /initial root/)
  const continuation = await f.agents.resume(a)
  await assert.rejects(f.ui.launch(f.root, 'notes', 'continuation', undefined, continuation), /initial root/)
  const {scope: omittedScope, ...unattached} = f.offer
  assert.equal(omittedScope, 'instance')
  const standalone = await f.machine.prepare(buildComposition(f.sources, 'notebook', ['save', 'read_notes'], ["machine.instance.read", "machine.state.read", "machine.state.write"], [], f.resources, [unattached]), f.grants)
  await assert.rejects(f.ui.launch(standalone, 'notes', 'wrong', undefined, a), /instance scope/)
  const free = await f.ui.launch(standalone, 'notes', 'standalone')
  const action = await f.ui.surfaces.accept(free, 'load', {}, 'load')
  const outcome = await f.machine.run(action.executionId!)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome.content), /no attached instance/)
})

test('context joins the accepted interaction before execution acknowledgement and never trusts page-authored instance fields', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const id = await f.start('one'), source = await f.ui.launch(f.root, 'notes', 'launcher', undefined, id)
  await assert.rejects(f.ui.surfaces.accept(source, 'save', {note: 'forged', instanceId: 'other'}, 'forged'), /additional|property|properties|input/i)
  const surfaces = new Surfaces(f.machine.state!, f.clock, async interaction => {
    const executionId = await f.machine.start(interaction.target, interaction.input, interaction.permissions, interaction.limits, interaction.id)
    assert.equal((await f.ui.surfaces.context(interaction.id))!.interaction.executionId, undefined)
    assert.equal((await f.machine.run(executionId)).status, 'completed')
    throw new Error('Lost execution acknowledgement')
  })
  await assert.rejects(surfaces.accept(source, 'save', {note: 'before acknowledgement'}, 'lost'), /Lost execution acknowledgement/)
  const count = f.machine.executions.length
  const recovered = await f.ui.surfaces.accept(source, 'save', {note: 'before acknowledgement'}, 'lost')
  assert.ok(recovered.executionId)
  assert.equal(f.machine.executions.length, count)
  assert.deepEqual((await f.machine.state!.get('user', `notes:${id}`)).value, ['before acknowledgement'])
  const publication = await f.ui.surfaces.resolve(source)
  assert.notEqual(publication.owner, recovered.executionId, 'Context association does not transfer publication ownership')
  const tool = instanceTools(f.machine, f.ui.instanceScope).find(item => item.id === "machine.instance.read")!
  assert.ok('tool' in tool)
  await assert.rejects(tool.tool.execute({}, {id: 'page-authored-call', signal: new AbortController().signal}), /Unknown|call/i)
})

test('an attached action cannot retire its interface merely because it can read the instance context', async t => {
  const f = await instanceUIFixture(); t.after(f.close)
  const handler = {path: 'retire_attached.md', content: `---
name: retire_attached
description: Attempt a publication mutation from an action.
language: javascript
input: {type: object, properties: {surface: {type: string}, revision: {type: integer}}, required: [surface, revision], additionalProperties: false}
tools: [machine.ui.unpublish]
---
export default async function(input, tools) { return tools['machine.ui.unpublish'](input) }`}
  const root = await f.machine.prepare(buildComposition([...f.sources, handler], 'notebook', ['save', 'read_notes', 'retire_attached'],
    ["machine.instance.read", "machine.state.read", "machine.state.write", "machine.ui.unpublish"], [], f.resources,
    [{...f.offer, actions: [{name: 'retire', entry: 'retire_attached', uses: 1, limits: {calls: 4, steps: 12, concurrency: 1, timeout: 30000}}]}]), f.grants)
  const id = await f.machine.invoke(root, 'notebook', undefined, {calls: 8, steps: 24, concurrency: 1, deadline: f.clock.now() + 30000}, 'fixture-root')
  const source = await f.ui.launch(root, 'notes', 'launcher', undefined, id)
  const action = await f.ui.surfaces.accept(source, 'retire', source, 'retire')
  const outcome = await f.machine.run(action.executionId!)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome.content), /outside this agent instance/)
  assert.equal((await f.ui.surfaces.resolve(source)).active, true)
})
