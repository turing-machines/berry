import assert from 'node:assert/strict'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {ModelResourceDescription} from '../../machine/models/resource.ts'
import {settings} from '../../tests/fixtures/client-navigation.ts'

export default async function run(session: DesktopSession) {
  await session.connectLocal()
  const read = () => session.api.resource('components', session.signal) as Promise<ComponentSnapshot>
  const initial = await read(), custody = await session.api.resource('secrets', session.signal) as SecretsSnapshot
  const vault = custody.stores.find(item => item.id === 'vault')!, router = initial.selections.find(item => item.id === 'openrouter')!
  await session.api.resource('secrets', session.signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'catalog-evaluation', value: 'unused-controlled-catalog-key', uses: ['model:openrouter'], hint: 'Unused isolated catalog witness'})
  await session.api.resource('components', session.signal, {id: router.id, version: router.version,
    selection: {package: router.selection!.package.id, revision: router.selection!.package.revision, enabled: true, configuration: {secret: 'catalog-evaluation'}}})
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  const supplied = await read(), targets = await session.api.targets(session.signal)
  const models = supplied.activation.bindings.find(item => item.id === 'openrouter')!.resources!
    .filter((resource): resource is ModelResourceDescription => 'model' in resource)
  const media = models.filter(resource => ['image-generation', 'video-generation'].includes(resource.model.operation))
  assert.deepEqual(media.map(resource => resource.model.id).sort(), ['openai/gpt-image-2.5-sunburst', 'openai/gpt-image-2.5-flare',
    'google/gemini-nano-banana-2.1', 'openai/gpt-image-2', 'google/gemini-3-pro-image', 'google/gemini-3.1-flash-image',
    'black-forest-labs/flux.2-pro', 'bytedance/seedance-2.5'].sort())
  assert.ok(models.some(resource => resource.model.id === 'anthropic/claude-opus-5.5'))
  assert.deepEqual(supplied.permissions, initial.permissions)
  await settings(session.page)
  await session.page.getByRole('button', {name: 'Components', exact: true}).click()
  await session.page.getByRole('button', {name: 'Agent access', exact: true}).click()
  for (const resource of media) await session.expect(session.page.getByRole('button', {name: 'Blocked: ' + resource.model.connection, exact: true})).toBeVisible()
  await session.evidence.save('access.png', await session.page.screenshot(), 'image/png')
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal()
  assert.deepEqual(await session.api.targets(session.signal), targets)
  assert.deepEqual((await read()).permissions, initial.permissions)
  const usage = await session.api.resource('usage', session.signal) as {completed: number; outstanding: number; unknown: number}
  assert.equal(usage.completed, 0); assert.equal(usage.outstanding, 0); assert.equal(usage.unknown, 0)
  await session.evidence.json('catalog', media)
  await session.evidence.json('result', {images: media.filter(resource => resource.model.operation === 'image-generation').length,
    videos: media.filter(resource => resource.model.operation === 'video-generation').length,
    grantsPreserved: true, targetsPreserved: true, visible: media.length, inferenceCalls: usage.completed})
}
