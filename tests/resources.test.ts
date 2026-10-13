import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {buildFixture} from './fixtures/build.ts'
import {callTool} from './fixtures/tool-call.ts'
import { developmentAccess } from '../composition/development.ts'
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { JavaScript } from '../adapters/code/javascript.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { compose } from '../composition/compose.ts'
import { buildAssembly, openAssembly, checkAssembly } from '../composition/assembly.ts'
import {buildFile} from '../composition/build.ts'
import { models } from '../composition/models.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference } from '../machine/memory/memory.ts'
import { buildComposition, readComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { Development } from '../composition/development.ts'
import type { ContentResourceData } from '../machine/content-resources.ts'
import type { Source } from '../native/compile.ts'

const javascript = new JavaScript()
after(() => javascript.close())
const catalog = new ModelCatalog([])
const options = { load: compositionLoader(catalog, [], javascript) }
const budget = () => ({ calls: 24, steps: 30, concurrency: 4, deadline: Date.now() + 20000 })
const noNetwork: typeof fetch = async () => { throw new Error('Unexpected network') }
const png = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg=='
function directory(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'berry-resources-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
function code(name: string, body: string, tools = ['read_resource']): Source {
  return { path: `${name}.md`, content: `---\n${stringify({ name, description: 'Packaged resource witness', language: 'javascript', input: { type: 'object' }, output: { type: 'object' }, tools })}---\n${body}` }
}
const reader = code('reader', `export default async function(input, tools) { return tools['read_resource'](input) }`)
const resource = (uri = 'file:///data.bin', blob = Buffer.from([0, 255, 128, 10]).toString('base64')): ContentResourceData => ({ uri, mimeType: 'application/octet-stream', blob })
const build = (contents = [resource()]) => buildComposition([reader], 'reader', [], [], [], contents)

const builds = buildFixture()

test('shared bytes have one address; installed resources survive revisions, restart and transfer without source files', async t => {
  const bytes = build([resource(), resource('file:///copy.bin')]), decoded = importBundle(bytes)
  const source = readComposition(ref => decoded.memory.get(ref), decoded.root)
  assert.equal(source.definition.resources![0]!.blob.$ref, source.definition.resources![1]!.blob.$ref)
  assert.equal(source.definition.resources![0]!.blob.$ref, address(resource().blob))
  assert.deepEqual(bytes, build([resource('file:///copy.bin'), resource()]), 'source order does not affect identity')
  const path = join(directory(t), 'machine.sqlite'), machine = await compose(path, [], 4, options)
  t.after(() => machine.close())
  const root = await machine.prepare(bytes, [])
  const pending = await machine.invoke(root, 'reader', { uri: 'file:///data.bin' }, budget())
  const revised = await machine.prepare(build([resource(undefined, 'AQID')]), [])
  const snapshot = await machine.export()
  await machine.close()
  const reopened = await compose(path, [], 4, options)
  t.after(() => reopened.close())
  assert.ok(reopened.installations.every(item => item.available))
  assert.deepEqual(await reopened.export(), snapshot, 'rebinding has no journal effects')
  const expected = { status: 'completed', content: { parts: [{ mediaType: 'application/octet-stream', raw: resource().blob }] } }
  assert.deepEqual(await reopened.run(pending), expected)
  const next = await reopened.invoke(revised, 'reader', { uri: 'file:///data.bin' }, budget())
  assert.deepEqual(await reopened.run(next), { status: 'completed', content: { parts: [{ mediaType: 'application/octet-stream', raw: 'AQID' }] } })
  assert.notEqual(reopened.inspect(pending).calls[0]!.target!.id, reopened.inspect(next).calls[0]!.target!.id)
  const receiver = await compose(join(directory(t), 'receiver.sqlite'), [], 4, options)
  t.after(() => receiver.close())
  const transferredBytes = await reopened.export(decoded.root)
  assert.deepEqual(transferredBytes, bytes)
  const transferred = await receiver.prepare(transferredBytes, [])
  const run = await receiver.invoke(transferred, 'reader', { uri: 'file:///copy.bin' }, budget())
  assert.deepEqual(await receiver.run(run), expected)
})

test('resource URI grants are local; invalid UTF-8 fails and empty files retain exact content', async t => {
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 4, options)
  t.after(() => machine.close())
  const first = await machine.prepare(build([resource(), resource('file:///empty.txt', '')]), [])
  await machine.prepare(build([resource('file:///private.txt', 'c2VjcmV0')]), [])
  for (const uri of ['file:///etc/passwd', 'https://example.com/data.bin', 'file:///private.txt']) {
    const id = await machine.invoke(first, 'reader', { uri }, budget())
    assert.equal((await machine.run(id)).status, 'failed', uri)
  }
  const invalid = await machine.invoke(first, 'reader', { uri: 'file:///data.bin', encoding: 'utf8' }, budget())
  assert.equal((await machine.run(invalid)).status, 'failed')
  for (const encoding of ['utf8', 'base64']) {
    const id = await machine.invoke(first, 'reader', { uri: 'file:///empty.txt', encoding }, budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: { parts: [encoding === 'utf8' ? { text: '' } : { mediaType: 'application/octet-stream', raw: '' }] } })
  }
})

test('invalid descriptors, collisions and corrupt resource content fail before publication', async t => {
  for (const content of [resource('relative'), resource('https://secret@example.com/a'), resource(undefined, 'AB=='),
    { ...resource(), mimeType: 'bad' }, { ...resource(), extra: true }]) assert.throws(() => build([content]))
  assert.throws(() => build([resource(), resource()]), /Duplicate resource/)
  assert.throws(() => buildComposition([reader], 'reader', [], ['read_resource'], [], [resource()]), /Conflicting resource/)
  const renamed = { ...reader, content: reader.content.replace('name: reader', 'name: read_resource') }
  assert.throws(() => buildComposition([renamed], 'read_resource', [], [], [], [resource()]), /collide/)
  const bytes = build(), decoded = importBundle(bytes), definition = readComposition(ref => decoded.memory.get(ref), decoded.root).definition
  const badBlob = decoded.memory.put('AB==')
  const corrupt = decoded.memory.put({ ...definition, resources: [{ ...definition.resources![0]!, blob: reference(badBlob) }] })
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 4, options)
  t.after(() => machine.close())
  const before = machine.revision, targets = machine.targets
  await assert.rejects(machine.prepare(exportBundle(decoded.memory, corrupt), []), /base64/)
  assert.equal(machine.revision, before)
  assert.deepEqual(machine.targets, targets)
  const archive = JSON.parse(Buffer.from(bytes).toString())
  const ref = definition.resources![0]!.blob.$ref
  const entry = archive.values.find((value: {ref: string}) => value.ref === ref)
  assert.ok(entry?.blocks.length, 'The original resource must have a retained physical page')
  entry.blocks[0] = {kind: 'value', value: 'AQID'}
  await assert.rejects(machine.prepare(Buffer.from(JSON.stringify(archive)), []))
  assert.equal(machine.revision, before)
})

test('an imported resource library is self-contained and shared by two callers after reopening', async t => {
  const library = buildComposition([reader], null, ['reader'], [], [], [resource()])
  const delegate = (name: string) => buildComposition([code(name, `export default async function(input, tools) { return tools['library'](input) }`, ['library'])], name, [], [], [{ name: 'library', bundle: library, export: 'reader' }])
  const path = join(directory(t), 'state.sqlite'), machine = await compose(path, [], 4, options)
  const first = await machine.prepare(delegate('first'), []), second = await machine.prepare(delegate('second'), [])
  await machine.close()
  const reopened = await compose(path, [], 4, options)
  t.after(() => reopened.close())
  assert.equal(reopened.targets.filter(target => target.definition.name === 'read_resource').length, 1)
  for (const [root, name] of [[first, 'first'], [second, 'second']] as const) {
    const id = await reopened.invoke(root, name, { uri: 'file:///data.bin' }, budget())
    assert.deepEqual(await reopened.run(id), { status: 'completed', content: { parts: [{ mediaType: 'application/octet-stream', raw: resource().blob }] } })
  }
})

test('source and built startup use identical resources after source removal, with bounded regular file access', async t => {
  const path = directory(t), files = [{ uri: 'file:///table.json', mimeType: 'application/json', path: 'table.json' }]
  writeFileSync(join(path, 'main.md'), readFileSync('bundles/resources/main.md'))
  writeFileSync(join(path, 'table.json'), readFileSync('bundles/resources/table.json'))
  writeFileSync(join(path, 'package.yaml'), readFileSync('bundles/resources/package.yaml'))
  writeFileSync(join(path, 'assembly.yaml'), stringify({ packages: {'berry/resources': {version: '1', source: './package.yaml'}}, entry: 'berry/resources', permissions: [],
    limits: { calls: 4, steps: 8, concurrency: 1, timeout: 10000 } }))
  const bytes = await buildAssembly(join(path, 'assembly.yaml'))
  assert.deepEqual(bytes, await buildAssembly('examples/machines/resources/machine.yaml'), 'physical paths do not enter composition identity')
  symlinkSync(join(path, 'table.json'), join(path, 'link.json'))
  for (const resource of ['link.json', '.']) {
    writeFileSync(join(path, 'package.yaml'), stringify({kind: 'library', name: 'test/resources', version: '1', resources: [{...files[0]!, path: resource}]}))
    await assert.rejects(buildFile(join(path, 'package.yaml')), /regular file/)
  }
  for (const file of ['main.md', 'table.json', 'assembly.yaml']) rmSync(join(path, file))
  const {machine, assembly} = await openAssembly(join(path, 'state.sqlite'), bytes, [], {}, noNetwork, javascript)
  t.after(() => machine.close())
  checkAssembly(machine, assembly)
  const id = await machine.start(assembly.entry!.target, undefined, assembly.entry!.permissions, budget())
  assert.deepEqual(await machine.run(id), { status: 'completed', content: { items: 2, total: 15 } })
})

test('development builds, installs and runs packaged data through the public tools', async t => {
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 2, options)
  t.after(() => machine.close())
  const tools = new Development(developmentAccess(machine), [], { calls: 12, steps: 20, concurrency: 2, timeout: 20000 }, new SystemClock(), undefined, builds.files).bindings
  async function execute(name: string, args: Json) {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    const result = await callTool(machine, binding, args)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return result.content as Record<string, Json>
  }
  const built = await execute("machine.package.build", builds.capture({ sources: [{ path: 'main.md', content: readFileSync('bundles/resources/main.md', 'utf8') }], entry: 'resource_report',
    resources: [{ uri: 'file:///table.json', mimeType: 'application/json', blob: Buffer.from('[{"amount":19}]').toString('base64') }] }))
  const textBuilt = await execute("machine.package.build", builds.capture({ sources: [{ path: 'main.md', content: readFileSync('bundles/resources/main.md', 'utf8') }], entry: 'resource_report',
    resources: [{ uri: 'file:///table.json', mimeType: 'application/json', text: '[{"amount":19}]' }] }))
  assert.equal(textBuilt.root, built.root, 'Text and identical base64 bytes have one canonical content identity')
  const buildTool = tools.find(binding => binding.id === "machine.package.build")!
  assert.ok('tool' in buildTool)
  for (const fields of [{}, {text: '', blob: ''}]) {
    const refused = await buildTool.tool.execute({sources: [], resources: [{uri: 'file:///empty.txt', mimeType: 'text/plain', ...fields}]},
      {id: 'invalid-resource', signal: new AbortController().signal})
    assert.equal(refused.isError, true)
    assert.match(JSON.stringify(refused.content), /manifest|Unsupported|Unexpected|unknown|required/i)
  }
  const installed = await execute("machine.package.prepare", { root: built.root! })
  const inspected = await execute("machine.preparation.inspect", {root: installed.root!})
  assert.deepEqual(inspected.resources, [{uri: 'file:///table.json', mimeType: 'application/json', text: '[{"amount":19}]'}])
  const started = await execute("machine.package.start", { root: installed.root!, entry: 'resource_report' })
  assert.deepEqual(await machine.run(started.executionId as string), { status: 'completed', content: { items: 1, total: 19 } })
})

test('a prompt entry reads packaged image bytes as a Tool result through both provider SDKs', async t => {
  for (const provider of ['openrouter', 'anthropic']) {
    const requests: any[] = [], connection = provider === 'openrouter' ? 'openrouter-haiku' : 'anthropic-haiku'
    const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], { openrouter: 'fixture', anthropic: 'fixture' }, async (_, init) => {
      requests.push(JSON.parse(String(init!.body)))
      return Response.json(provider === 'openrouter'
        ? { choices: [{ finish_reason: requests.length === 1 ? 'tool_calls' : 'stop', message: requests.length === 1
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'image', type: 'function', function: { name: 'read_resource', arguments: '{"uri":"file:///image.png"}' } }] }
          : { role: 'assistant', content: 'Observed' } }] }
        : requests.length === 1 ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'image', name: 'read_resource', input: { uri: 'file:///image.png' } }] }
          : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Observed' }] })
    }, [connection])
    const source = { path: 'vision.md', content: '---\nname: vision\ndescription: Read a packaged image\nmodel: {select: {operation: generation, input_modalities: [image]}}\ntools: [read_resource]\n---\nRead file:///image.png and describe it.' }
    const machine = await compose(join(directory(t), 'state.sqlite'), catalog.bindings, 4, { load: compositionLoader(catalog, [connection]) })
    t.after(() => machine.close())
    const root = await machine.prepare(buildComposition([source], 'vision', [], [], [], [{ uri: 'file:///image.png', mimeType: 'image/png', blob: png }]), [connection])
    const id = await machine.invoke(root, 'vision', 'Describe the packaged image.', budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Observed' })
    assert.equal(requests.length, 2)
    const message = requests[1].messages.at(-2)
    if (provider === 'openrouter') {
      assert.equal(message.tool_call_id, 'image')
      assert.deepEqual(message.content, [{ type: 'image_url', image_url: { url: `data:image/png;base64,${png}` } }])
    } else {
      assert.equal(message.content[0].tool_use_id, 'image')
      assert.deepEqual(message.content[0].content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }])
    }
  }
})
