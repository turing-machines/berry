import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import type {DesktopSession} from '../windows/session.ts'
import type {ComponentSnapshot} from '../../machine/components.ts'
import type {SecretsSnapshot} from '../../machine/secrets.ts'
import type {Execution} from '../../server/protocol.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {videoStudioConnections} from '../../scripts/video-studio-package.ts'
import {readFile as readManifest} from '../../machine/files.ts'

export default async function run(session: DesktopSession, input: {job: string; sha256: string}) {
  assert.match(input.job, /^[a-f0-9-]{36}$/)
  assert.match(input.sha256, /^[a-f0-9]{64}$/)
  const {signal, expect} = session
  await session.connectLocal()
  let api = session.api
  const first = await api.resource('components', signal) as ComponentSnapshot
  const custody = await api.resource('secrets', signal) as SecretsSnapshot
  const vault = custody.stores.find(store => store.id === 'vault' && store.available && store.writable)!
  assert.ok(vault)
  await api.resource('secrets', signal, {action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'unused-studio-media', value: 'controlled-unused-media-credential', uses: ['model:gemini-media'], hint: 'Unused Video Studio preparation dependency'})
  for (const [id, selection] of [
    ['files', {package: 'files', revision: first.packages.find(item => item.id === 'files')!.revision, enabled: true}],
    ['gemini-media', {package: 'gemini-media', revision: '2', enabled: true, configuration: {secret: 'unused-studio-media'}}],
    ['ffmpeg', {package: 'ffmpeg', revision: first.packages.find(item => item.id === 'ffmpeg')!.revision, enabled: true, dependencies: {computer: 'computer'}, configuration: {ffmpeg: process.execPath, ffprobe: process.execPath}}],
    ['higgsfield', {package: 'higgsfield', revision: '2', enabled: true,
      configuration: {authorization: 'studio-higgsfield', authentication: 'cli', tools: ['balance', 'job_status']}}],
  ] as const) {
    await api.resource('components', signal, {id, version: first.selections.find(item => item.id === id)?.version ?? 0, selection})
    await session.evidence.json('configured/' + id, {id, revision: selection.revision})
  }
  await session.close(); await session.launch(); await session.attachLocal(); api = session.api
  let components = await api.resource('components', signal) as ComponentSnapshot
  const view = components.activation.views.find(item => item.owner === 'higgsfield' && item.profile === 'oauth-connections-v1')!
  assert.ok(view?.available)
  const updatedCustody = await api.resource('secrets', signal) as SecretsSnapshot
  const store = updatedCustody.stores.find(item => item.id === 'vault')!
  await api.resource(view.resource, signal, {action: 'import', connection: 'higgsfield', credential: session.credential('HIGGSFIELD_CLI_SECRET'),
    version: null, store: {store: store.id, identity: store.identity, revision: store.revision}})
  const authorization = await api.resource(view.resource, signal) as {connections: {status: string}[]}
  assert.equal(authorization.connections[0]?.status, 'ready')
  await session.evidence.json('authorization', authorization)
  const grants = [...new Set([...components.permissions.selected.permissions, "machine.catalog.read", "files.read", "files.read", "machine.context.read",
    "machine.instance.state.read", "machine.instance.state.write", modelDefaults.classification, 'higgsfield.mcp', "web.download", ...Object.values(videoStudioConnections)])]
  await api.resource('components', signal, {action: 'permissions', version: components.permissions.selected.version, permissions: grants})
  await session.close(); await session.launch(); await session.attachLocal(); api = session.api
  components = await api.resource('components', signal) as ComponentSnapshot
  assert.ok(components.permissions.applied.permissions.includes('higgsfield.mcp'))
  const content = await api.resource('configuration', signal, {action: 'capture', package: 'example/video-studio@1'}) as {root: string}
  const prepared = await api.prepare(content.root, grants, signal, videoStudioConnections)
  const selections = await api.installations(signal)
  await api.selectInstallation('video-studio', selections.find(item => item.id === 'video-studio')?.version ?? 0, prepared.root, signal)
  const open = async () => {
    await allAgents(session.page)
    await session.page.getByRole('button', {name: 'Open Video Studio', exact: true}).click()
    await expect(session.page.getByRole('textbox', {name: 'Message', exact: true})).toBeEditable()
  }
  await open()
  await expect(session.page.getByRole('button', {name: 'Interface', exact: true})).toBeVisible()
  await expect(session.page.frameLocator('#workspace-dock iframe').getByText('No project yet. Describe the film you want in the conversation.', {exact: true})).toBeVisible()
  const instance = (await api.instances(signal)).find(item => item.name === 'video-studio')!
  const execution = instance.executionId
  const trace = async (): Promise<Execution['calls'][number][]> => {
    const pending = [execution], seen = new Set<string>(), calls: Execution['calls'][number][] = []
    while (pending.length) {
      const id = pending.shift()!
      if (seen.has(id)) continue
      assert.ok(seen.size < 256)
      seen.add(id)
      const value = await session.api.inspect(id, signal)
      calls.push(...value.calls); pending.push(...value.calls.flatMap(call => call.childId ? [call.childId] : []))
    }
    return calls
  }
  // Full original outcomes remain in the sealed History. This public index
  // avoids treating a component's authorization-status metadata as a secret.
  const retainCalls = (calls: Execution['calls'][number][]) => session.evidence.json('calls', calls.map(call => ({
    id: call.id, target: call.target && {id: call.target.id, version: call.target.version}, args: call.args,
    childId: call.childId, async: call.async ?? false, status: call.outcome?.status ?? 'pending',
  })))
  const request = `Use the connected Higgsfield resource to read the current balance and collect my existing completed video job ${input.job}. Discover the permitted tools and their schemas, read that original job, then download its original video into Berry and report its retained file reference and original media link. Use background resource calls so the chat stays responsive. This is collection only: no generation, no new film, no planning, no workspace change and no payment. Do not put this clip into the project editor. Reply briefly.`
  await session.evidence.text('request', request)
  const composer = session.page.getByRole('textbox', {name: 'Message', exact: true})
  await composer.fill(request); await composer.press('Enter')
  let completed: Execution['calls'][number] | undefined
  let quietSince = Date.now(), previous = ''
  for (;;) {
    signal.throwIfAborted()
    const current = await session.api.inspect(execution, signal)
    assert.equal(current.outcome, null, 'The original conversation terminated; never replay the request')
    const calls = await trace()
    const state = JSON.stringify([current.waitingInput, calls.map(call => [call.id, call.outcome])])
    if (state !== previous) {previous = state; quietSince = Date.now()}
    completed = calls.find(call => call.target?.id === "web.download" && call.outcome?.status === 'completed')
    if (completed && current.waitingInput && calls.every(call => call.outcome)) break
    if (current.waitingInput && calls.every(call => call.outcome) && Date.now() - quietSince > 10000) {
      await retainCalls(calls)
      assert.fail('The original conversation ended its turn without retaining the requested video')
    }
    await delay(500, undefined, {signal})
  }
  await expect(composer).toBeEditable()
  const calls = await trace()
  await retainCalls(calls)
  assert.ok(calls.some(call => call.target?.id === "machine.catalog.read" && call.outcome?.status === 'completed'))
  assert.ok(calls.some(call => call.target?.definition.name === 'load_tool' && call.outcome?.status === 'completed'))
  const provider = calls.filter(call => call.target?.id === 'higgsfield.mcp')
  const operations = await Promise.all(provider.map(async call => ({call, args: await session.api.value(call.args!, signal) as {action: string; tool?: string; arguments?: string}})))
  for (const {args} of operations) if (args.action === 'call') assert.ok(['balance', 'job_status'].includes(args.tool!))
  assert.ok(operations.some(({call, args}) => args.tool === 'balance' && call.outcome?.status === 'completed'))
  assert.ok(operations.some(({call, args}) => args.tool === 'job_status' && args.arguments?.includes(input.job) && call.outcome?.status === 'completed'))
  const file = (completed!.outcome!.content as {file: {$ref: string}}).file
  const manifest = readManifest(await session.api.value(file.$ref, signal))
  const bytes = Buffer.concat(await Array.fromAsync(session.api.file(file.$ref, signal)))
  assert.equal(bytes.length, manifest.bytes)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), input.sha256)
  assert.equal(manifest.mediaType, 'video/mp4')
  await session.evidence.save('original-video.mp4', bytes, 'video/mp4')
  await session.evidence.json('media', {file, manifest})
  await session.evidence.save('studio.png', await session.page.screenshot(), 'image/png')
  const before = calls.map(call => ({id: call.id, target: call.target, outcome: call.outcome}))
  await session.close(); await session.launch(undefined, {credentials: false}); await session.attachLocal(); await open()
  assert.equal((await session.api.instances(signal)).find(item => item.id === instance.id)?.executionId, execution)
  assert.deepEqual((await trace()).map(call => ({id: call.id, target: call.target, outcome: call.outcome})), before)
  assert.equal(createHash('sha256').update(Buffer.concat(await Array.fromAsync(session.api.file(file.$ref, signal)))).digest('hex'), input.sha256)
  await session.evidence.json('result', {connected: true, discovered: true, originalCollected: true, retained: true, restarted: true, editable: true})
}
