import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {Reset, retainMachineSetup} from '../composition/reset.ts'

test('Video Studio stays selected after reset even while its configured resources are unavailable', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-video-catalog-')), file = join(directory, 'machine.sqlite')
  await mkdir(join(directory, 'workspace'))
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, JSON.stringify({entry: null, capabilities: [], packages: {}, permissions: [], limits: {calls: 16, steps: 64, concurrency: 2, timeout: 30000}}))
  const bytes = await buildAssembly(declaration)
  let owner: {host: HostComponents} & Awaited<ReturnType<typeof openAssembly>>
  const open = async () => {
    const host = await new HostComponents({workspace: join(directory, 'workspace'), state: file, environment: {}}, undefined, assemblyConfiguration(bytes)).open()
    return {host, ...await openAssembly(file, bytes, host, {}, async () => {throw Error('Catalog and reset cannot dispatch inference')}, host.code)}
  }
  const close = async () => {await owner.host.close(); await owner.machine.close()}
  owner = await open()
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const channel = () => owner.host.channels(owner.machine).find(channel => channel.name === 'configuration')!
  const capture = async () => {
    const configuration = await channel().read(AbortSignal.timeout(10000)) as {bundles: string[]}
    assert.ok(configuration.bundles.includes('example/video-studio@1'))
    const result = await channel().send({action: 'capture', package: 'example/video-studio@1'}, AbortSignal.timeout(10000)) as {root: string}
    const inspected = await owner.machine.inspectBundle(result.root)
    assert.equal(inspected.package.agents!['video-studio']!.title, 'Video Studio')
    assert.ok(inspected.requirements!.some(item => item.name === 'image.sunburst'))
    assert.ok(!owner.machine.targets.some(target => target.id === 'image.sunburst'))
    assert.equal(owner.machine.executions.length, 0)
    return result.root
  }
  const original = await capture(), id = owner.machine.id, generation = owner.machine.generation
  const connections = {'image.sunburst': 'my-images.image', 'video.render': 'my-editor.render'}
  await channel().send({id: 'video-studio', version: 0, selection: {package: original, permissions: [], connections}}, AbortSignal.timeout(10000))
  assert.ok(owner.machine.selections.some(selection => selection.id === 'video-studio'))
  await close()
  const reset = new Reset(directory, retainMachineSetup)
  reset.request(id, generation); await reset.complete()
  owner = await open()
  assert.equal(owner.machine.id, id); assert.ok(owner.machine.generation > generation)
  assert.equal(owner.machine.selections.length, 1, 'The selected agent is part of machine configuration')
  assert.equal(owner.machine.selections[0]!.root, original)
  assert.deepEqual(owner.machine.selections[0]!.permissions, [])
  assert.deepEqual(owner.machine.selections[0]!.connections, connections)
  assert.equal(await capture(), original, 'The distribution restores the same original package without old History')
  assert.deepEqual((await channel().read(AbortSignal.timeout(10000)) as any).configuration.packages,
    [{id: 'video-studio', package: original, permissions: [], connections}])
})
