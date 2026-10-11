import assert from 'node:assert/strict'
import {cp, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import {buildFile} from '../../composition/build.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const source = join(session.profile, 'manifest-source'), artifact = join(session.profile, 'component.bundle')
  await cp(new URL('../fixtures/package-manifest/', import.meta.url), source, {recursive: true})
  const component = await buildFile(join(source, 'package.yaml'))
  const agent = await buildFile(join(source, 'agent/package.yaml'))
  await writeFile(artifact, component)
  const snapshot = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  const before = await snapshot()
  const acquired = await session.api.resource('components', session.signal, {action: 'acquire', source: artifact,
    integrity: 'sha256:' + createHash('sha256').update(component).digest('hex')}) as {package: {id: string; revision: string}}
  const selection = {package: acquired.package.id, revision: acquired.package.revision, enabled: true, configuration: {label: 'chosen by user'}}
  await assert.rejects(session.api.resource('components', session.signal, {id: 'portable', version: 0, selection}), {status: 409})
  assert.deepEqual((await snapshot()).selections, before.selections, 'Refusal must not select or consume an installation version')
  await session.api.resource('components', session.signal, {id: 'portable', version: 0, selection: {...selection, trusted: true}})
  await rm(source, {recursive: true}); await rm(artifact)
  const reopen = async () => {await session.close(); await session.launch(); await session.attachLocal()}
  await reopen()
  const active = await snapshot()
  assert.equal(active.activation.bindings.find(item => item.id === 'portable')?.status, 'ready')
  assert.deepEqual(active.permissions.selected.permissions, before.permissions.selected.permissions, 'Acquisition and selection grant nothing')
  await session.api.resource('components', session.signal, {action: 'permissions', version: active.permissions.selected.version,
    permissions: [...active.permissions.selected.permissions, 'portable.read']})
  const root = await session.api.admit(agent, session.signal), prepared = await session.api.prepare(root, ['portable.read'], session.signal)
  await session.api.resource('configuration', session.signal, {id: 'manifest-reader', version: 0, selection: {package: root, preparation: prepared.root}})
  const listed = (await session.api.info(session.signal)).agents.filter(item => item.selection?.id === 'manifest-reader')
  assert.equal(listed.length, 1, 'One flat agent package publishes one agent')
  assert.equal(listed[0]!.name, 'manifest-agent')
  assert.equal(listed[0]!.title, 'Manifest reader')
  const execution = await session.api.invoke(prepared.root, 'read', 'manifest-transfer', session.signal)
  const observed = await session.wait(() => session.api.inspect(execution, session.signal), value => value.outcome !== null)
  assert.deepEqual(observed.outcome, {status: 'completed', content: {value: 'original portable bytes', label: 'chosen by user'}})
  await session.evidence.json('transfer', {package: acquired.package, execution: observed, selection: active.selections.find(item => item.id === 'portable')})
  const selected = active.selections.find(item => item.id === 'portable')!
  await session.api.resource('components', session.signal, {id: 'portable', version: selected.version, selection: null})
  await reopen()
  const removed = await snapshot()
  assert.equal(removed.selections.find(item => item.id === 'portable')!.selection, null)
  assert.ok(!removed.activation.bindings.some(item => item.id === 'portable' && item.status === 'ready'))
  assert.deepEqual((await session.api.inspect(execution, session.signal)).outcome, observed.outcome)
  const denied = await session.api.invoke(prepared.root, 'read', 'manifest-removed', session.signal)
  const refused = await session.wait(() => session.api.inspect(denied, session.signal), value => value.outcome !== null)
  assert.match(JSON.stringify(refused.outcome), /resource_unavailable/)
  await session.evidence.json('removal', {selection: removed.selections.find(item => item.id === 'portable'), refused})
  await session.evidence.save('desktop.png', await session.page.screenshot({fullPage: true}), 'image/png')
  await session.evidence.json('result', {singleAgent: true, trustRequired: true, noImplicitGrants: true, sourceIndependent: true,
    componentInvoked: true, settingsRetained: true, removalRetained: true, originalOutcomeRetained: true, removedCallRefused: true})
}
