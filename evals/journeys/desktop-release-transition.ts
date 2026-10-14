import assert from 'node:assert/strict'
import {dirname, join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {componentMeaning, type ComponentRecord, type ComponentPackage} from '../../machine/components.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {DesktopSession} from '../windows/session.ts'

export default async function run(session: DesktopSession) {
  const runtime = join(dirname(process.execPath), '../host')
  const {distribution} = await import(pathToFileURL(join(runtime, 'composition/distribution.ts')).href) as typeof import('../../composition/distribution.ts')
  const candidates = distribution.types.map(Type => Type.package)
  const components = () => session.api.resource('components', session.signal) as Promise<{selections: ComponentRecord[]; permissions: {selected: {version: number; permissions: string[]}}}>
  const change = async (id: string, selection: Json) => {
    const previous = (await components()).selections.find(item => item.id === id)!
    const input = {id, version: previous.version, selection}
    const review = await session.api.resource('components', session.signal, {...input, dryRun: true}) as {review: string}
    await session.api.resource('components', session.signal, {...input, review: review.review})
  }
  await session.connectLocal()
  const originalMachine = await session.api.info(session.signal)
  const originalSource = `---
name: main
description: Retain the same input-driven conversation across a reviewed Tool contract update.
language: javascript
conversation: true
tools: [get_state, set_state, cancel_call]
port: {input: true, output: true, limits: {messages: 128, bytes: 65536, pending: 8}}
---
export default async function (input, tools, context) {
  for (;;) {
    const message = await context.receive();
    const held = await tools['get_state']({key: 'release-transition'});
    if (message.content === 'seed') await tools['set_state']({key: 'release-transition', version: held.version, value: 'original-value'});
    context.emit({type: 'response.completed', response: {id: message.id, content: held.value || 'seeded'}});
  }
}`
  const packaged = (source: string, grants: string[]) => packageBundle(buildComposition([{path: 'main.md', content: source}], 'main', [], grants),
    {name: 'test/release-transition', version: '1'}, {witness: {entry: 'main', title: 'Release witness', description: 'Controlled retained conversation'}})
  const bytes = packaged(originalSource, ['get_state', 'set_state', 'cancel_call'])
  const content = await session.api.admit(bytes, session.signal)
  const prepared = await session.api.prepare(content, ['get_state', 'set_state', 'cancel_call'], session.signal)
  await session.api.selectInstallation('release-witness', 0, prepared.root, session.signal)
  const agent = (await session.api.info(session.signal)).agents.find(item => item.title === 'Release witness')!
  const instance = await session.api.openAgent(agent.id, session.signal)
  await session.api.sendInput(instance, {id: 'first', content: 'seed'}, session.signal)
  await session.wait(() => session.historyRecords(instance), rows => rows.some(row => row.direction === 'output' && JSON.stringify(row.content).includes('seeded')))
  const originalHistory = await session.historyRecords(instance)
  const original = await components()
  const replacements = original.selections.flatMap(item => {
    const chosen = item.selection
    if (!chosen?.enabled || candidates.some(pkg => pkg.id === chosen.package.id && pkg.revision === chosen.package.revision && componentMeaning(pkg) === componentMeaning(chosen.package))) return []
    const replacement = candidates.filter(pkg => pkg.id === chosen.package.id).sort((a,b) => Number(b.revision)-Number(a.revision))[0]
    assert.ok(replacement, 'The candidate must retain every selected component owner')
    return [{item, replacement}]
  })
  assert.ok(replacements.some(item => item.item.id === 'computer'))
  const affected = new Set(replacements.map(item => item.item.id))
  for (let again = true; again;) {
    again = false
    for (const item of original.selections) if (item.selection?.enabled && !affected.has(item.id) && Object.values(item.selection.dependencies).some(id => affected.has(id))) {affected.add(item.id); again = true}
  }
  const request = (item: ComponentRecord, pkg: ComponentPackage, enabled: boolean): Json => {
    const {package: _package, ...selection} = item.selection!
    return {...selection, package: pkg.id, revision: pkg.revision, enabled} as Json
  }
  for (const item of original.selections.filter(item => affected.has(item.id))) await change(item.id, request(item, item.selection!.package, false))
  await session.close(); session.selectCandidate(); await session.launch(); await session.attachLocal()
  let configuration = await session.api.resource('configuration', session.signal) as any
  await session.api.resource('configuration', session.signal, {action: 'capabilities', version: configuration.capabilities.version,
    capabilities: [...new Set([...configuration.capabilities.selected, 'machine.state.read', 'machine.state.write', 'machine.call.cancel'])]})
  for (const item of original.selections.filter(item => affected.has(item.id))) {
    const pkg = replacements.find(next => next.item.id === item.id)?.replacement ?? item.selection!.package
    await change(item.id, request(item, pkg, true))
  }
  await session.close(); await session.launch(); await session.attachLocal()
  const grants = (await components()).permissions.selected
  await session.api.resource('components', session.signal, {action: 'permissions', version: grants.version,
    permissions: [...new Set([...grants.permissions.filter(id => !['get_state','set_state','cancel_call'].includes(id)), 'machine.state.read','machine.state.write','machine.call.cancel'])]})
  const permissions = ['machine.state.read', 'machine.state.write', 'machine.call.cancel']
  const nextContent = await session.api.admit(packaged(originalSource.replaceAll('get_state', 'machine.state.read').replaceAll('set_state','machine.state.write').replaceAll('cancel_call','machine.call.cancel'),
    permissions), session.signal)
  const premature = await session.api.prepare(nextContent, permissions, session.signal)
  await session.close(); await session.launch(); await session.attachLocal()
  const retained = await session.api.preparations(session.signal)
  assert.equal(retained.find(item => item.root === premature.root)!.available, false,
    'A changed host ceiling invalidates exact old communication contracts; prepare only after its activation')
  const next = await session.api.prepare(nextContent, permissions, session.signal)
  const selected = (await session.api.installations(session.signal)).find(item => item.id === 'release-witness')!
  const review = await session.api.reviewInstallation(selected.id, selected.version, next.root, session.signal)
  await session.api.applyInstallation(selected.id, selected.version, next.root, review.review, session.signal)
  const held = (await session.api.instances(session.signal)).find(item => item.id === instance)!
  await session.api.applyConversationUpdate(await session.api.reviewConversationUpdate(instance, held.executionId, next.root, session.signal,
    {resetState: true, input: {resume: 'reviewed-input'}}), session.signal)
  await session.api.sendInput(instance, {id: 'second', content: 'read'}, session.signal)
  await session.wait(() => session.historyRecords(instance), rows => rows.some(row => row.direction === 'output' && JSON.stringify(row.content).includes('original-value')))
  const after = await session.historyRecords(instance)
  assert.deepEqual(after.slice(0, originalHistory.length), originalHistory)
  assert.equal((await session.api.info(session.signal)).machineId, originalMachine.machineId)
  await session.close(); await session.launch(); await session.attachLocal()
  assert.ok((await session.api.instances(session.signal)).some(item => item.id === instance))
  assert.equal((await session.api.conversationSettings(instance, session.signal)).status, 'applied')
  await session.evidence.json('result', {sameInstance: true, sameHistory: true, originalValueRetained: true, restarted: true,
    replacedComponents: replacements.map(item => item.item.id), nativeAliasesAdded: false})
}
