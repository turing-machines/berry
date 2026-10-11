import {test} from 'node:test'
import type {TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildAssembly, openAssembly, assemblyConfiguration} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {buildComposition} from '../native/build.ts'
import {retainFile, fileBytes, readFile as fileManifest} from '../machine/files.ts'
import {videoStudioConnections} from '../scripts/video-studio-package.ts'
import type {Json} from '../machine/memory/value.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUbcAAAAASUVORK5CYII=', 'base64')
const cases = [
  ['sunburst_final', 'openai/gpt-image-2.5-sunburst', {quality: 'max'}],
  ['sunburst_draft', 'openai/gpt-image-2.5-sunburst', {quality: 'high'}],
  ['flare_final', 'openai/gpt-image-2.5-flare', {quality: 'max'}],
  ['flare_draft', 'openai/gpt-image-2.5-flare', {quality: 'high'}],
] as const
const connections = Object.fromEntries(Object.entries(videoStudioConnections).filter(([name]) => name.startsWith('image.')))
const permissions = ['openrouter-jev', ...Object.values(connections)]
const limits = () => ({calls: 32, steps: 96, concurrency: 2, deadline: Date.now() + 30000})

async function fixture(t: TestContext, send: typeof fetch) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-image-routing-')), workspace = join(directory, 'workspace'), state = join(directory, 'machine.sqlite')
  await mkdir(workspace)
  const assembly = join(directory, 'assembly.yaml')
  await writeFile(assembly, JSON.stringify({entry: null, packages: {"berry/openrouter": {version: "2"}}, capabilities: [], permissions,
    limits: {calls: 64, steps: 192, concurrency: 2, timeout: 60000}}))
  const content = await buildAssembly(assembly)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}, credentialEnvironment: {}}, undefined, assemblyConfiguration(content)).open()
    try {return {host, ...await openAssembly(new FileStore(state), content, host, {openrouter: 'controlled-unused-key'}, send, host.code)}}
    catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const sources = await Promise.all(['prepare_image.md', 'choose_image.md', 'generate_image.md', 'image-profiles.mjs'].map(async path =>
    ({path, content: await readFile(new URL('../bundles/video-studio/' + path, import.meta.url), 'utf8')})))
  const bundle = buildComposition([...sources, {path: 'produce.md', content: `---
name: produce
description: Exercise the authored selection and execution chain.
language: javascript
tools: [prepare_image, generate_image]
---
export default async (input, tools) => tools.generate_image(await tools.prepare_image(input));
`}], 'produce', ['generate_image'], Object.keys(connections))
  const root = await owner.machine.prepare(bundle, permissions, connections)
  return {get owner() {return owner}, root, bundle,
    async reopen() {await owner.host.close(); await owner.machine.close(); owner = await open()},
    async invoke(input: Json, entry = 'produce') {
      const id = await owner.machine.invoke(root, entry, input, limits())
      return {id, outcome: await owner.machine.run(id)}
    }}
}

test('Video Studio routes all four classifier choices through captured media schemas with exact prompts and real reference bytes', async t => {
  let selected = '', decisions = 0
  const requests: any[] = [], evidence: any[] = []
  const f = await fixture(t, async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (body.questions) {
      decisions++
      evidence.push(body.state.input)
      return Response.json({model: body.model, usage: {input_tokens: 100, output_tokens: 0},
        answers: Object.fromEntries(Object.entries(body.questions).map(([name, q]: [string, any]) => {
          assert.ok(Object.hasOwn(q.criteria, selected), JSON.stringify(q.criteria))
          return [name, {type: 'choice', choice: selected, confidence: 1,
            probabilities: Object.fromEntries(Object.keys(q.criteria).map(key => [key, Number(key === selected)]))}]
        }))})
    }
    requests.push(body)
    return Response.json({data: [{b64_json: png.toString('base64'), media_type: 'image/png'}], usage: {cost: 0.02}})
  })
  const reference = (await retainFile(f.owner.machine.retain.bind(f.owner.machine), (async function* () {yield png})(), {mediaType: 'image/png', filename: 'original.png'})).file
  for (const [index, [profile, model, settings]] of cases.entries()) {
    selected = profile
    const prompt = 'Exact original scene: amber glass in rain. Кириллица, "quotes", and original details.'
    const input = {prompt, ...(index % 2 ? {references: [reference]} : {reference}), context: {brief: 'Original user brief', role: 'frame'}}
    const {id, outcome} = await f.invoke(input)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as any
    assert.equal(result.imageSelection.id, profile)
    assert.deepEqual(result.imageSelection.settings, {aspect_ratio: '16:9', n: 1, ...settings})
    const wire = requests.at(-1)
    assert.equal(wire.model, model); assert.equal(wire.prompt, prompt)
    for (const [key, value] of Object.entries(settings)) assert.equal(wire[key], value)
    assert.ok(JSON.stringify(wire.input_references).includes(png.toString('base64')))
    assert.equal(evidence.at(-1).prompt, prompt); assert.equal(evidence.at(-1).referenceCount, 1)
    assert.equal(evidence.at(-1).candidates.length, 4)
    assert.ok(evidence.at(-1).candidates.every((c: any) => c.resource.input.properties.settings))
    const manifest = fileManifest(await f.owner.machine.value(result.file.$ref))
    assert.deepEqual(Buffer.concat(await Array.fromAsync(fileBytes({get: f.owner.machine.value.bind(f.owner.machine)}, manifest))), png)
    if (index === cases.length - 1) {
      await f.reopen()
      assert.deepEqual(await f.owner.machine.run(id), outcome)
      assert.equal(requests.length, cases.length, 'Observation/reopen must not reselect or repeat generation')
    }
  }
  assert.equal(decisions, cases.length)
  const usage = await f.owner.assembly.usage.read() as any
  assert.equal(usage.completed, 8); assert.equal(usage.outstanding, 0)
  await assert.rejects(() => f.owner.machine.prepare(f.bundle, permissions.filter(id => id !== connections['image.flare']), connections), /permission|grant/i)
})

test('invalid selection refuses before media; lost media submission never falls back to another model', async t => {
  let invalid = true, selections = 0, images = 0
  const f = await fixture(t, async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    if (body.questions) {
      selections++
      return Response.json({model: body.model, usage: {input_tokens: 100, output_tokens: 0},
        answers: Object.fromEntries(Object.entries(body.questions).map(([name, q]: [string, any]) => [name,
          {type: 'choice', choice: invalid ? 'unavailable' : 'sunburst_final', confidence: 1,
            probabilities: Object.fromEntries(Object.keys(q.criteria).map(key => [key, Number(key === (invalid ? 'unavailable' : 'sunburst_final'))]))}]))})
    }
    images++; throw Error('Lost original submission acknowledgement')
  })
  const first = await f.invoke({prompt: 'A frame'})
  assert.notEqual(first.outcome.status, 'completed'); assert.equal(images, 0)
  const illegal = await f.invoke({profile: 'undeclared', request: {prompt: 'A frame'}}, 'generate_image')
  assert.notEqual(illegal.outcome.status, 'completed'); assert.equal(images, 0)
  invalid = false
  const lost = await f.invoke({prompt: 'A frame'})
  assert.notEqual(lost.outcome.status, 'completed'); assert.equal(images, 1)
  await f.reopen(); await f.owner.machine.run(lost.id)
  assert.equal(images, 1); assert.equal(selections, 2)
})
