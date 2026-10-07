import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Json} from '../../machine/memory/value.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  assert.equal((await session.api.info(session.signal)).agents.length, 0, 'The predecessor begins without model credentials')
  const components = () => session.api.resource('components', session.signal) as unknown as Promise<ComponentSnapshot>
  const select = async (id: string, change: Record<string, Json>) => {
    const before = (await components()).selections.find(item => item.id === id)!
    const selection = before.selection!
    const request = {id, version: before.version, selection: {package: selection.package.id, revision: selection.package.revision,
      enabled: selection.enabled, dependencies: selection.dependencies, ...(selection.configuration ? {configuration: selection.configuration} : {}), ...change}}
    const review = await session.api.resource('components', session.signal, {...request, dryRun: true}) as any
    await session.api.resource('components', session.signal, {...request, review: review.review})
    return review
  }
  await select('windows-audio', {enabled: false})
  const secrets = await session.api.resource('secrets', session.signal) as unknown as SecretsSnapshot
  const store = secrets.stores.find(item => item.available && item.writable)!
  const named = await session.api.resource('secrets', session.signal, {action: 'create', store: store.id, identity: store.identity,
    revision: store.revision, name: 'UPGRADE_FIXTURE', value: 'fixture-no-inference', uses: ['model:openrouter'], hint: 'Upgrade witness; no inference'}) as unknown as SecretsSnapshot
  const credential = named.entries.find(item => item.name === 'UPGRADE_FIXTURE')!
  await select('openrouter', {configuration: {secret: credential.id}})
  await session.close(); await session.launch(); await session.attachLocal()
  const original = await session.api.info(session.signal)
  assert.equal(original.agents.length, 2)
  assert.ok(original.agents.every(agent => agent.available), JSON.stringify(original.agents))
  for (const agent of original.agents) await session.api.openAgent(agent.id, session.signal)
  await session.wait(() => session.api.instances(session.signal), instances => instances.length === 2
    && instances.every(instance => instance.status === 'idle' && instance.waitingInput))
  const observe = async () => {
    const info = await session.api.info(session.signal), snapshot = await components()
    const instances = await session.api.instances(session.signal)
    const preparations = await session.api.preparations(session.signal)
    return {machine: info.machineId, agents: info.agents, selections: await session.api.installations(session.signal),
      preparations, instances: await Promise.all(instances.map(item => session.api.inspect(item.id, session.signal))),
      permissions: snapshot.permissions!.selected,
      audio: snapshot.activation.bindings.find(item => item.id === 'windows-audio')?.status,
      dispatches: (await Promise.all(instances.map(item => session.api.inspect(item.id, session.signal))))
        .reduce((sum, item) => sum + item.calls.filter(call => call.dispatched).length, 0)}
  }
  const before = await observe()
  assert.equal(before.instances.length, 2)
  const retain = async (name: string, value: Awaited<ReturnType<typeof observe>>) => session.evidence.json(name, value,
    {publicSchemas: value.preparations.flatMap(item => item.installation.bindings.map(target => target.definition))})
  await retain('before', before)
  await session.close(); session.selectCandidate(); await session.launch(); await session.attachLocal()
  assert.ok((await session.api.info(session.signal)).agents.every(agent => agent.available), 'Recipe adoption preserves both original agents')
  await retain('adopted', await observe())
  const review = await select('windows-audio', {enabled: true})
  await session.evidence.json('review', review)
  await session.close(); await session.launch(); await session.attachLocal()
  await retain('after', await observe())
  await select('windows-audio', {enabled: false})
  await session.close(); await session.launch(); await session.attachLocal()
  await retain('disabled', await observe())
}
