import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {stringify} from 'yaml'
import {setTimeout as delay} from 'node:timers/promises'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {buildComposition} from '../native/build.ts'
import {retainFile} from '../machine/files.ts'
import {videoReviewPackage} from '../scripts/video-studio-package.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'

test('independent media components reuse machine connections, Content, Services and Usage without activation coupling', {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-media-components-')), workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  await mkdir(workspace)
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({entry: null, packages: {}, capabilities: ["machine.instance.state.read", "machine.instance.state.write", "machine.service.inspect", "machine.service.replace"],
    permissions: [], limits: {calls: 64, steps: 128, concurrency: 4, timeout: 30000}}))
  const assembly = await buildAssembly(declaration)
  const originalFetch = globalThis.fetch
  let submissions = 0
  const image = Buffer.from('controlled-image').toString('base64')
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith('https://generativelanguage.googleapis.com/')) return originalFetch(input, init)
    assert.match(String(input), /models\/gemini-3\.1-flash-image:generateContent$/)
    assert.equal(init?.method, 'POST'); submissions++
    const body = JSON.parse(String(init?.body))
    assert.equal(body.contents[0].parts[0].text, 'One retained image')
    return Response.json({responseId: 'receipt-' + submissions, candidates: [{content: {parts: [{inlineData: {mimeType: 'image/png', data: image}}]}}],
      usageMetadata: submissions === 3
        ? {promptTokenCount: 200, candidatesTokenCount: 1391, totalTokenCount: 1591, candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 1120}]}
        : {promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12, candidatesTokensDetails: [{modality: 'IMAGE', tokenCount: 2}]}})
  }
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}, credentialEnvironment: {}}, undefined, assemblyConfiguration(assembly)).open()
    try {return {host, ...await openAssembly(new FileStore(state), assembly, host, {}, async () => {throw Error('Unexpected text model')}, host.code, new Map(), undefined, '5')}}
    catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  t.after(async () => {globalThis.fetch = originalFetch; await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const channel = (name: string) => owner.host.channels(owner.machine).find(channel => channel.name === name)!
  const signal = () => AbortSignal.timeout(20000)
  const reopen = async () => {await owner.host.close(); await owner.machine.close(); owner = await open()}
  const grant = async (permissions: string[]) => {
    const snapshot = await channel('components').read(signal()) as ComponentSnapshot
    await channel('components').send({action: 'permissions', version: snapshot.permissions.selected.version, permissions}, signal())
  }
  const bytes = await videoReviewPackage(), source = join(directory, 'review.bundle')
  await writeFile(source, bytes)
  const acquired = await channel('components').send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  await channel('components').send({id: 'review', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision, enabled: true, trusted: true}}, signal())
  await rm(source)
  const reviewGrants = ["machine.instance.state.read", "machine.instance.state.write", "machine.service.inspect", "machine.service.replace", 'review.open']
  await grant(reviewGrants)
  await reopen()
  assert.ok(!owner.machine.targets.some(target => target.id === "computer.exec" || target.id.startsWith('gemini-media.') || target.id.startsWith('ffmpeg.')))
  const file = (await retainFile(value => owner.machine.retain(value), (async function* () {yield Buffer.from('retained-video')})(), {mediaType: 'video/mp4', filename: 'saved.mp4'})).file
  const reviewSource = await readFile(new URL('./fixtures/media-review.md', import.meta.url), 'utf8')
  const consumer = buildComposition([{path: 'open_review.md', content: reviewSource}, {path: 'show.md', content:
    "---\nname: show\ndescription: Review an existing project\nlanguage: javascript\ntools: [machine.instance.state.write, open_review]\n---\nexport default async (input, tools) => {await tools[\"machine.instance.state.write\"]({key: \"project\", version: 0, value: input}); return tools.open_review({})}"}],
  'show', [], ["machine.instance.state.read", "machine.instance.state.write", "machine.service.inspect", "machine.service.replace", 'video.review'])
  const prepared = await owner.machine.prepare(consumer, reviewGrants, {'video.review': 'review.open'})
  const limits = () => ({calls: 32, steps: 96, concurrency: 4, deadline: Date.now() + 20000})
  const id = await owner.machine.invoke(prepared, 'show', {plan: {title: 'Saved film'}, edits: [{file, seconds: 9}], shots: [], reviews: []}, limits())
  const outcome = await owner.machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const services = async () => (await channel('services').read(signal()) as any).items as any[]
  let service = (await services()).find(item => item.instanceId === id)
  assert.equal(await (await originalFetch(service.observation.url + 'media/0.mp4')).text(), 'retained-video')
  assert.equal(submissions, 0, 'Playback needs neither a provider credential nor a process')

  await channel('components').send({id: 'vault', version: 0, selection: {package: 'vault', revision: '1', enabled: true}}, signal())
  await reopen()
  const vault = (await channel('secrets').read(signal()) as SecretsSnapshot).stores.find(item => item.id === 'vault')!
  await channel('secrets').send({action: 'create', store: vault.id, identity: vault.identity, revision: vault.revision,
    name: 'media-key', value: 'controlled-test-credential', uses: ['model:media'], hint: 'Controlled SDK transport'}, signal())
  await channel('components').send({id: 'media', version: 0, selection: {package: 'gemini-media', revision: '2', enabled: true, configuration: {secret: 'media-key'}}}, signal())
  await grant([...reviewGrants, 'media.image'])
  await reopen()
  assert.ok(!owner.machine.targets.some(target => target.id === "computer.exec" || target.id.startsWith('ffmpeg.')))
  const mediaTarget = owner.machine.targets.find(target => target.id === 'media.image')!
  const roots = await Promise.all(['poster', 'illustrator'].map(async name => owner.machine.prepare(buildComposition([{path: name + '.md', content:
    `---\nname: ${name}\ndescription: Independent media consumer\nlanguage: javascript\ntools: [picture]\n---\nexport default (input, tools) => tools.picture(input)`}], name, [], ['picture']), ['media.image'], {picture: 'media.image'})))
  const calls = await Promise.all(roots.map((root, index) => owner.machine.invoke(root, ['poster', 'illustrator'][index]!, {prompt: 'One retained image'}, limits())))
  const results = await Promise.all(calls.map(call => owner.machine.run(call)))
  for (const result of results) {assert.equal(result.status, 'completed', JSON.stringify(result)); assert.equal((result.content as any).assets.length, 1)}
  assert.equal(submissions, 2)
  assert.equal((await owner.assembly.usage.read() as any).usd, '0.00025')
  assert.equal(owner.machine.installations.find(item => item.root === prepared)?.available, true)

  // Processing appears independently; it cannot change accepted generation or
  // playback. Actual FFmpeg execution has a separate native witness.
  await channel('components').send({id: 'computer', version: 0, selection: {package: 'computer', revision: '3', enabled: true}}, signal())
  await channel('components').send({id: 'editor', version: 0, selection: {package: 'ffmpeg', revision: '2', enabled: true,
    dependencies: {computer: 'computer'}, configuration: {ffmpeg: process.execPath, ffprobe: process.execPath}}}, signal())
  await reopen()
  assert.deepEqual(owner.machine.targets.find(target => target.id === 'media.image'), mediaTarget)
  await channel('services').open?.()
  const restored = signal()
  for (;;) {
    restored.throwIfAborted()
    service = (await services()).find(item => item.instanceId === id)
    if (service?.status === 'running' && service.observation?.url) break
    await delay(10, undefined, {signal: restored})
  }
  assert.equal(service.status, 'running')
  assert.equal(await (await originalFetch(service.observation.url + 'media/0.mp4')).text(), 'retained-video')
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(id).outcome!), outcome)
  for (const [index, call] of calls.entries()) assert.deepEqual(await owner.machine.run(call), results[index])
  assert.equal(submissions, 2, 'Restoration and adding processing perform no inference')
  assert.ok(owner.machine.targets.some(target => target.id === 'editor.probe'))
  const partial = await owner.machine.invoke(roots[0]!, 'poster', {prompt: 'One retained image'}, limits())
  const partialResult = await owner.machine.run(partial)
  assert.equal(partialResult.status, 'completed'); assert.equal((partialResult.content as any).assets.length, 1)
  assert.equal((partialResult.content as any).billingUnknown, true)
  const afterPartial = await owner.assembly.usage.read() as any
  assert.equal(afterPartial.unknown, 1); assert.equal(afterPartial.uncovered, 0)
  assert.equal(afterPartial.provisional_usd, '0.087733')
  const subsequent = await owner.machine.invoke(roots[1]!, 'illustrator', {prompt: 'One retained image'}, limits())
  assert.equal((await owner.machine.run(subsequent)).status, 'completed')
  assert.equal(submissions, 4, 'The next consumer runs without redoing the completed image')
})
