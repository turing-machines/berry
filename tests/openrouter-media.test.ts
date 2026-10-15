import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {stringify} from 'yaml'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {buildComposition} from '../native/build.ts'
import {fileBytes, readFile, retainFile} from '../machine/files.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {modelCost} from '../machine/models/cost.ts'
import type {Json} from '../machine/memory/value.ts'
import type {TestContext} from 'node:test'
import type {Tool} from '../machine/control/tool.ts'
import {trailing, types} from './fixtures/mp4.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUbcAAAAASUVORK5CYII=', 'base64')
const imageName = 'openrouter-gpt-image-2.5-sunburst', videoName = 'openrouter-seedance-2.5', video = trailing(false)
async function setup(t: TestContext, send: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-openrouter-media-')), workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  await mkdir(workspace)
  const path = join(directory, 'assembly.yaml')
  await writeFile(path, stringify({entry: null, packages: {"berry/openrouter": {version: "2"}},
    capabilities: [], permissions: [imageName, videoName], limits: {calls: 32, steps: 64, concurrency: 2, timeout: 30000}}))
  const content = await buildAssembly(path)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}, credentialEnvironment: {}}, undefined, assemblyConfiguration(content)).open()
    try {return {host, ...await openAssembly(new FileStore(state), content, host, {openrouter: 'controlled-secret'}, send, host.code, new Map(), undefined, '5')}}
    catch(error) {await host.close(); throw error}
  }
  let current = await open()
  t.after(async () => {await current.host.close(); await current.machine.close(); await rm(directory, {recursive: true, force: true})})
  const compile = (target: string) => current.machine.prepare(buildComposition([{path: 'produce.md', content:
    '---\nname: produce\ndescription: Retain one generated asset\nlanguage: javascript\ntools: [generate]\n---\nexport default (input, tools) => tools.generate(input)'}], 'produce', [], ['generate']), [target], {generate: target})
  return {get current() {return current}, compile,
    async reopen() {await current.host.close(); await current.machine.close(); current = await open()},
    async invoke(target: string, input: Json) {
      const root = await compile(target), id = await current.machine.invoke(root, 'produce', input, {calls: 12, steps: 32, concurrency: 2, deadline: Date.now() + 20000})
      return {id, outcome: await current.machine.run(id)}
    }}
}

test('OpenRouter catalog exposes finite media without selecting it for a text routine', async t => {
  const fixture = await setup(t, async () => {throw Error('Listing cannot dispatch inference')})
  const inventory = new OpenRouterComponent().describe()
  assert.ok(inventory.models.some(m => m.id === 'anthropic/claude-opus-5.5'))
  assert.equal(inventory.models.filter(m => m.operation === 'image-generation').length, 7)
  assert.equal(inventory.models.filter(m => m.operation === 'video-generation').length, 1)
  const model = fixture.current.assembly.catalog.resolve({provider: 'openrouter', id: 'bytedance/seedance-2.5'}, {operation: 'video-generation'})
  assert.ok(!('context_length' in model.descriptor))
  assert.equal(model.settings.duration, 5)
  assert.throws(() => fixture.current.assembly.catalog.resolve({provider: 'openrouter', id: 'bytedance/seedance-2.5'}, {operation: 'generation', tools: false, structured_output: false}), /No configured model/)
  assert.throws(() => fixture.current.assembly.catalog.resolve({provider: 'openrouter', id: 'bytedance/seedance-2.5'}, {operation: 'video-generation'}, new Set()), /outside the supplied permissions/)
  assert.equal(modelCost(model.descriptor, {cost: 0.0000001}).usd, '0.0000001')
  assert.equal(modelCost(model.descriptor, {cost: 0.0000001}).basis, 'provider_reported')
  assert.equal(modelCost(model.descriptor, {cost: -1}).usd, null)
  assert.equal(modelCost(model.descriptor, {}).usd, null)
})

test('an acknowledged video job survives host reopen, keeps its video ready to play and missing cost never becomes free generation', async t => {
  let submissions = 0, polls = 0
  const fixture = await setup(t, async (_url, init) => {
    if (init?.method === 'POST') {submissions++; return Response.json({id: 'retained-job', status: 'pending'}, {status: 202})}
    if (String(_url).endsWith('/content')) return new Response(Buffer.from(video), {headers: {'content-type': 'Video/MP4; profile="original"'}})
    if (++polls === 1) return Response.json({error: 'Read failed'}, {status: 503})
    return Response.json({id: 'retained-job', status: 'completed'})
  })
  const operation = () => (fixture.current.assembly.catalog.bindings.find(binding => binding.id === videoName) as {tool: Tool}).tool
  const input = {prompt: 'An original scene', settings: {duration: 4}}, call = {id: 'original-media-operation', signal: AbortSignal.timeout(10000)}
  const pending = await operation().execute(input, call)
  assert.equal(pending.retry?.mode, 'recover'); assert.equal(submissions, 1)
  await fixture.reopen()
  const retained = await operation().recover!(input, call)
  assert.equal(retained?.isError, false); assert.equal(submissions, 1); assert.equal(polls, 2)
  const output = retained!.content as {file: {$ref: string}}
  const manifest = readFile(await fixture.current.machine.value(output.file.$ref))
  assert.equal(manifest.mediaType, 'Video/MP4; profile="original"')
  // The provider's index trails its media data; the kept video plays while it downloads.
  const kept = Buffer.concat(await Array.fromAsync(fileBytes({get: fixture.current.machine.value.bind(fixture.current.machine)}, manifest)))
  assert.deepEqual(types(video), ['ftyp', 'free', 'mdat', 'moov']); assert.deepEqual(types(kept), ['ftyp', 'moov', 'free', 'mdat'])
  assert.equal(kept.length, video.length)
  const totals = await fixture.current.assembly.usage.read() as any
  assert.equal(totals.completed, 1); assert.equal(totals.usd, '0'); assert.equal(totals.unknown, 1); assert.equal(totals.stopped, true)
  assert.equal((await operation().execute(input, {...call, id: 'later-media-operation'})).isError, true)
  assert.equal(submissions, 1, 'Unknown original cost cannot be replaced by a zero charge to allow another paid request')
})

test('image generation sends actual admitted reference pixels and retains exact bytes and original cost across reopen', async t => {
  let submissions = 0
  const fixture = await setup(t, async (url, init) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/images'); assert.equal(init?.method, 'POST')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer controlled-secret'); assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init?.body)); assert.equal(body.model, 'openai/gpt-image-2.5-sunburst')
    assert.equal(body.quality, 'high'); assert.equal(body.n, 1)
    assert.equal(body.input_references[0].image_url.url, 'data:image/png;base64,' + png.toString('base64'))
    submissions++
    return Response.json({created: 1, data: [{b64_json: png.toString('base64'), media_type: 'image/png'}], usage: {cost: 0.04}})
  })
  const {file} = await retainFile(value => fixture.current.machine.retain(value), (async function* () {yield png})(), {mediaType: 'image/png', filename: 'source.png'})
  const {id, outcome} = await fixture.invoke(imageName, {prompt: 'A different composition', reference: file})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const output = outcome.content as any
  const manifest = readFile(await fixture.current.machine.value(output.file.$ref))
  const memory = {get: fixture.current.machine.value.bind(fixture.current.machine)}
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes(memory, manifest))), png)
  assert.equal(output.receipt.data[0].b64_json, undefined)
  assert.equal((await fixture.current.assembly.usage.read() as any).usd, '0.04')
  const target = fixture.current.machine.targets.find(target => target.id === imageName)
  await fixture.reopen()
  assert.deepEqual(fixture.current.machine.targets.find(item => item.id === imageName), target)
  assert.deepEqual(await fixture.current.machine.run(id), outcome)
  assert.equal(submissions, 1)
  assert.equal((await fixture.current.assembly.usage.read() as any).usd, '0.04')
})

test('video observation and download failures recover one original job and settle its original Usage once', async t => {
  let submissions = 0, polls = 0, downloads = 0
  const fixture = await setup(t, async (url, init) => {
    const path = new URL(String(url)).pathname
    if (init?.method === 'POST') {
      assert.equal(path, '/api/v1/videos'); submissions++
      const body = JSON.parse(String(init.body)); assert.equal(body.duration, 4); assert.equal(body.model, 'bytedance/seedance-2.5')
      return Response.json({id: 'original-job', status: 'pending'}, {status: 202})
    }
    if (path.endsWith('/content')) {
      downloads++
      if (downloads === 1) throw Error('Connection lost during original download')
      return new Response('original-video-bytes', {headers: {'content-type': 'video/mp4'}})
    }
    polls++
    if (polls === 1) return Response.json({error: 'temporary observation error'}, {status: 503})
    assert.equal(path, '/api/v1/videos/original-job')
    return Response.json({id: 'original-job', status: 'completed', usage: {cost: 0.23}})
  })
  const {outcome} = await fixture.invoke(videoName, {prompt: 'An original moving scene', settings: {duration: 4}})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome)); assert.equal(submissions, 1)
  assert.equal(polls, 2); assert.equal(downloads, 2)
  const totals = await fixture.current.assembly.usage.read() as any
  assert.equal(totals.usd, '0.23'); assert.equal(totals.completed, 1); assert.equal(totals.outstanding, 0); assert.equal(totals.unknown, 0)
})

test('large acknowledged images use Content instead of the bounded State record', async t => {
  // Larger than State's 1 MiB canonical JSON allowance. The provider transport
  // witness checks exact bytes and does not claim to decode this controlled PNG.
  const large = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024, 7)])
  let submissions = 0
  const fixture = await setup(t, async () => {
    submissions++
    return Response.json({data: [{b64_json: large.toString('base64'), media_type: 'image/png'}], usage: {cost: 0.2}})
  })
  const {id, outcome} = await fixture.invoke(imageName, {prompt: 'A large retained image'})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const output = outcome.content as any
  const manifest = readFile(await fixture.current.machine.value(output.file.$ref))
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: fixture.current.machine.value.bind(fixture.current.machine)}, manifest))), large)
  await fixture.reopen()
  assert.deepEqual(await fixture.current.machine.run(id), outcome)
  assert.equal(submissions, 1)
  assert.equal((await fixture.current.assembly.usage.read() as any).usd, '0.2')
})

test('lost submission never dispatches a replacement; invalid media settings fail before effects', async t => {
  let submissions = 0
  const fixture = await setup(t, async () => {submissions++; throw Error('Lost acknowledgement containing controlled-secret')})
  const invalid = await fixture.invoke(videoName, {prompt: 'A scene', settings: {duration: 2}})
  assert.equal(submissions, 0); assert.notEqual(invalid.outcome.status, 'completed')
  const lost = await fixture.invoke(videoName, {prompt: 'A scene', settings: {duration: 4}})
  assert.notEqual(lost.outcome.status, 'completed'); assert.equal(submissions, 1)
  assert.doesNotMatch(JSON.stringify(lost.outcome), /controlled-secret/)
  await fixture.reopen(); await fixture.current.machine.run(lost.id)
  assert.equal(submissions, 1)
  const totals = await fixture.current.assembly.usage.read() as any
  assert.equal(totals.usd, '0'); assert.ok(totals.unknown > 0)
})
