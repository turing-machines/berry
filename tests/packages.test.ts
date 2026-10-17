import {ControlledGeneration} from './fixtures/model-resource.ts'
import {after, test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {crc32, deflateRawSync} from 'node:zlib'
import {mkdtempSync, rmSync, writeFileSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {packageBundle, packageContent, readPackage, readPackageMetadata} from '../machine/package.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {importBundle, exportBundle, bundleLimits} from '../machine/memory/bundle.ts'
import type {Json} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {readPackageSource} from '../adapters/packages/source.ts'
import {readPackageArchive} from '../adapters/packages/archive.ts'
import {acquirePackage, decodePackage} from '../composition/package.ts'
import {buildFile} from '../composition/build.ts'
import {compose} from '../composition/compose.ts'
import {developmentAccess, Development} from '../composition/development.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {readContentResources, ContentResourceReader} from '../machine/content-resources.ts'
import {cli, machineClient} from './fixtures/cli.ts'

const runtime = new JavaScript()
after(() => runtime.close())
const load = compositionLoader(new ModelCatalog([]), [], runtime)
const budget = () => ({calls: 16, steps: 50, concurrency: 2, deadline: Date.now() + 20000})
const signal = () => AbortSignal.timeout(20000)
const metadata = {name: 'example/echo', version: '1.0.0'}
const code = (name: string, body: string, tools: string[] = []) => ({path: `${name}.md`,
  content: `---\n${stringify({name, description: 'Package witness', language: 'javascript', tools})}---\n${body}`})
const library = (version: string) => packageBundle(buildComposition([code('echo', `export default function(input) {return input + ${JSON.stringify(version)}}`)], null, ['echo']), {...metadata, version})
const app = (version: string) => packageBundle(buildComposition([code('main', 'export default async function(input, tools) {return tools.echo(input)}', ['echo'])],
  'main', [], [], [{name: 'echo', bundle: library(version), export: 'echo'}]), {name: 'example/app', version})
const pluginManifest = { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'sample', version: '1.0.0' }

test('decoded package bytes cannot be replaced through the caller Buffer after validation', async () => {
  const original = app('1.0.0'), supplied = Buffer.from(original)
  const pending = decodePackage(supplied, {format: 'bundle'}, signal())
  supplied.fill(0)
  const decoded = await pending
  assert.deepEqual(Buffer.from(decoded), Buffer.from(original))
  assert.doesNotThrow(() => importBundle(decoded))
})
const skill = (name = 'sample') => `---\nname: ${name}\ndescription: Analyze a document.\nallowed-tools: Bash(secret)\n---\nRead references/guide.txt. Keep {{env.secret}}, {{unresolved}}, [[unresolved]] and $HOME literal.\n`

// Small standards-based ZIP writer for malformed-input witnesses; production
// decoding uses yauzl. Duplicate names and modes are intentional test inputs.
function archive(entries: readonly Readonly<{name: string; content: string | Uint8Array; mode?: number}>[]): Uint8Array {
  const local: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name), raw = Buffer.from(entry.content), compressed = deflateRawSync(raw)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc32(raw), 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(raw.length, 22); header.writeUInt16LE(name.length, 26)
    local.push(header, name, compressed)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); header.copy(record, 6, 4, 28)
    record.writeUInt32LE(((entry.mode ?? 0x81a4) << 16) >>> 0, 38); record.writeUInt32LE(offset, 42)
    central.push(record, name); offset += header.length + name.length + compressed.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}

test('package identity wraps arbitrary content without adding execution, authority or label-based resolution', () => {
  const memory = new Memory(), root = memory.put({document: 'Retained data'})
  const original = exportBundle(memory, root), bytes = packageBundle(original, metadata), imported = importBundle(bytes)
  const pkg = readPackage(imported.memory.get(imported.root))
  assert.equal(pkg.content.$ref, root)
  assert.deepEqual(packageContent(ref => imported.memory.get(ref), imported.root), {root, package: pkg})
  assert.deepEqual(exportBundle(imported.memory, root), original)
  assert.deepEqual(packageBundle(original, metadata), bytes)
  assert.notEqual(importBundle(packageBundle(original, {...metadata, version: '2.0.0'})).root, imported.root)
  assert.throws(() => packageBundle(bytes, metadata), /already packaged/)
  assert.throws(() => readPackageMetadata({...metadata, grants: ["computer.exec"]}), /unexpected grants/)
  const nested = imported.memory.put({...pkg, content: reference(imported.root)})
  assert.throws(() => packageContent(ref => imported.memory.get(ref), nested), /not another package/)
})

test('packaged revisions share one prepare/select path, retain pending work and data across update, rollback and recovery', async t => {
  const first = await compose(new MemoryStore(), [], 2, {load})
  t.after(() => first.close())
  const bytes = app('1.0.0'), admitted = await first.admit(bytes)
  assert.equal(first.installations.length, 0)
  const original = await first.prepare(bytes, [])
  assert.equal(await first.prepare(bytes, []), original)
  assert.deepEqual(first.selections, [])
  const before = await first.invoke(original, 'main', 'Pending: ', budget())
  const selected = await first.selectInstallation('my-app', 0, original)
  const retained = await first.state!.set('app-data', 'diary', 0, {meals: 7})
  const newer = await first.prepare(app('2.0.0'), [])
  const updated = await first.selectInstallation('my-app', selected.version, newer)
  await assert.rejects(first.selectInstallation('my-app', selected.version, original), /version conflict/)
  const unrelated = await first.prepare(library('1.0.0'), [])
  await assert.rejects(first.selectInstallation('my-app', updated.version, unrelated), /distribution name/)
  assert.deepEqual(await first.run(before), {status: 'completed', content: 'Pending: 1.0.0'})
  const after = await first.invoke(newer, 'main', 'Updated: ', budget())
  assert.deepEqual(await first.run(after), {status: 'completed', content: 'Updated: 2.0.0'})
  const rolledBack = await first.selectInstallation('my-app', updated.version, original)
  assert.deepEqual(await first.state!.get('app-data', 'diary'), retained)
  assert.equal(first.installations.find(item => item.root === original)!.package!.name, 'example/app')
  const clone = await compose(new MemoryStore(), [], 2, {load, bundle: await first.export()})
  t.after(() => clone.close())
  assert.deepEqual(clone.selections.find(item => item.id === 'my-app'), rolledBack)
  assert.deepEqual(await clone.state!.get('app-data', 'diary'), retained)
  assert.deepEqual(clone.inspect(before).outcome, first.inspect(before).outcome)
  assert.equal(clone.installations.find(item => item.root === original)!.package!.version, '1.0.0')
  const receiver = await compose(new MemoryStore(), [], 2, {load})
  t.after(() => receiver.close())
  const received = await receiver.prepare(await first.export(admitted), [])
  const invocation = await receiver.invoke(received, 'main', 'Transferred: ', budget())
  assert.deepEqual(await receiver.run(invocation), {status: 'completed', content: 'Transferred: 1.0.0'})
  assert.equal(receiver.installations.length, 1, 'Dependency closure requires no separate library installation')
  assert.deepEqual(receiver.selections, [])
})

test('original package metadata survives asynchronous archive decoding', async () => {
  const options = {format: 'skill' as const, package: {...metadata, name: 'example/original'}}
  const pending = decodePackage(archive([{name: 'sample/SKILL.md', content: skill()}]), options, signal())
  options.package.name = 'example/replacement'
  const {memory, root} = importBundle(await pending)
  assert.equal(readPackage(memory.get(root)).name, 'example/original')
})

test('original package integrity remains required while the source is being read', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-package-admission-')), path = join(directory, 'source.berry')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const bytes = app('1.0.0'); writeFileSync(path, bytes)
  const options = {format: 'bundle' as const, integrity: 'sha256:' + '0'.repeat(64)}
  const pending = acquirePackage(path, options, signal())
  options.integrity = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  await assert.rejects(pending, /integrity mismatch/)
})

test('skill and plugin archives lower to content libraries, preserve bytes and never acquire executable grants', async t => {
  const source = archive([{name: 'sample/SKILL.md', content: skill()}, {name: 'sample/references/guide.txt', content: 'Reference'},
    {name: 'sample/scripts/run.py', content: 'raise RuntimeError("Must not run on import")'}, {name: 'sample/assets/image.bin', content: Uint8Array.of(0, 255, 5)}])
  const bytes = await decodePackage(source, {format: 'skill', package: {...metadata, name: 'example/sample'}}, signal())
  const {memory, root} = importBundle(bytes), content = packageContent(ref => memory.get(ref), root)
  const composition = readComposition(ref => memory.get(ref), content.root)
  assert.equal(composition.definition.entry, null)
  assert.deepEqual(composition.routines, [])
  assert.deepEqual(composition.definition.requirements, [])
  assert.equal(composition.exports[0]!.definition.name, 'sample')
  assert.equal((composition.exports[0] as {instructions: string}).instructions.includes('{{env.secret}}'), false)
  const resources = readContentResources(ref => memory.get(ref), composition.definition.resources!)
  assert.equal(Buffer.from(resources.find(item => item.uri === 'file:///sample/SKILL.md')!.blob, 'base64').toString(), skill())
  const reader = new ContentResourceReader(ref => memory.get(ref), composition.definition.resources!)
  const read = await reader.execute({uri: 'file:///sample/SKILL.md', encoding: 'utf8'}, {id: 'read', signal: signal()})
  assert.deepEqual(read, {isError: false, content: {parts: [{text: skill()}]}})
  const machine = await compose(new MemoryStore(), [], 1, {load})
  t.after(() => machine.close())
  const prepared = await machine.prepare(bytes, [])
  assert.deepEqual(machine.installations[0]!.installation.exports, [])
  assert.deepEqual(machine.executions, [])
  await machine.selectInstallation('sample', 0, prepared)
  assert.equal(machine.installations[0]!.installation.permissions.length, 0)
  const plugin = archive([{name: 'plugin.json', content: JSON.stringify(pluginManifest)},
    {name: 'skills/sample/SKILL.md', content: skill()}, {name: 'skills/other/SKILL.md', content: skill('other')}])
  const bundled = importBundle(await decodePackage(plugin, {format: 'agent-plugin'}, signal()))
  const packaged = readPackage(bundled.memory.get(bundled.root))
  assert.equal(packaged.name, 'sample')
  assert.equal(readComposition(ref => bundled.memory.get(ref), packaged.content.$ref).exports.length, 2)
  await assert.rejects(decodePackage(archive([{name: 'plugin.json', content: JSON.stringify(pluginManifest)}, {name: 'mcp.json', content: '{}'}]), {format: 'agent-plugin'}, signal()), /skills only/)
})

test('archive and transport boundaries reject corruption, traversal, collisions, bombs, cancellation and digest mismatch', async () => {
  const files = [{name: 'sample/SKILL.md', content: skill()}], bytes = archive(files)
  const integrity = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  await decodePackage(bytes, {format: 'skill', package: metadata, integrity}, signal())
  await assert.rejects(decodePackage(bytes, {format: 'skill', package: metadata, integrity: 'sha256:' + '0'.repeat(64)}, signal()), /integrity mismatch/)
  for (const entries of [
    [{name: '../escape', content: ''}], [{name: '/absolute', content: ''}], [{name: 'a\\b', content: ''}],
    [{name: 'link', content: '../target', mode: 0xa1ff}], [...files, ...files],
    [{name: 'a', content: ''}, {name: 'a/b', content: ''}], [{name: 'a/b', content: ''}, {name: 'a', content: ''}],
    [{name: 'A/one', content: ''}, {name: 'a/two', content: ''}], [{name: 'bomb', content: Buffer.alloc(bundleLimits.bytes + 1)}],
  ]) await assert.rejects(readPackageArchive(archive(entries), signal()))
  // A file's own size refuses nothing; the package's files together fit the bundle it becomes.
  assert.equal((await readPackageArchive(archive([{name: 'asset.bin', content: Buffer.alloc(2 * 1024 * 1024, 7)}]), signal())).get('asset.bin')!.length, 2 * 1024 * 1024)
  const corrupt = Buffer.from(bytes), central = corrupt.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  corrupt.writeUInt32LE(0, central + 16)
  await assert.rejects(readPackageArchive(corrupt, signal()), /Corrupt/)
  await assert.rejects(decodePackage(bytes, {format: 'skill', package: metadata}, AbortSignal.abort(new Error('Stopped'))), /Stopped/)
  await assert.rejects(readPackageSource('http://example.test/pkg', signal()), /HTTPS/)
  let requests = 0
  const redirect = (async () => {requests++; return new Response(null, {status: 302, headers: {location: 'http://example.test/pkg'}})}) as typeof fetch
  await assert.rejects(readPackageSource('https://example.test/pkg', signal(), redirect), /HTTPS/)
  assert.equal(requests, 1)
  const tooBig = (async () => new Response('small', {headers: {'content-length': String(bundleLimits.bytes + 1)}})) as typeof fetch
  await assert.rejects(readPackageSource('https://example.test/pkg', signal(), tooBig), /byte limit/)
  const response = (async () => new Response(Buffer.from(bytes))) as typeof fetch
  assert.deepEqual(await readPackageSource('https://example.test/pkg', signal(), response), bytes)
})

test('two model consumers activate the same imported skill using ordinary load and its scoped resource reader', async t => {
  const bytes = await decodePackage(archive([{name: 'sample/SKILL.md', content: skill()}]), {format: 'skill', package: metadata}, signal())
  const descriptor: GenerationDescriptor = {connection: 'model', version: '1', provider: 'controlled', id: 'package-test', operation: 'generation',
    input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: false,
    context_length: 20000, max_output_tokens: 1000, settings: {type: 'object', additionalProperties: false, properties: {max_output_tokens: {type: 'integer'}}},
    defaults: {max_output_tokens: 500}, pricing: null, source: 'Controlled package witness', observed_at: '2026-09-30'}
  let requests = 0
  const generation: Generation = {definition: {name: 'generate', description: 'Controlled package witness', input: {type: 'object'}, output: {type: 'object'}},
    prepare: input => input as Json,
    async execute(args) {
      const input = args as GenerationInput, phase = requests++ % 3
      let result: GenerationResult = {status: 'completed', text: 'Read exact skill', calls: [], continuation: null, usage: {total_tokens: 100}, metadata: null}
      if (phase === 0) {
        const from = /reference: (sha256:[0-9a-f]{64})/.exec(input.instructions)![1]!
        assert.deepEqual(input.tools.map(tool => tool.name), ['load'])
        result = {...result, status: 'tool_calls', text: '', calls: [{id: 'activate', name: 'load', args: {from}}]}
      } else if (phase === 1) {
        const reader = input.tools.find(tool => tool.input?.properties?.uri?.enum?.includes('file:///sample/SKILL.md'))!
        assert.ok(reader)
        assert.equal(input.tools.length, 2)
        result = {...result, status: 'tool_calls', text: '', calls: [{id: 'read', name: reader.name, args: {uri: 'file:///sample/SKILL.md', encoding: 'utf8'}}]}
      } else {
        assert.ok(JSON.stringify(input).includes('{{env.secret}}'))
        assert.equal(input.tools.length, 2, 'allowed-tools metadata never offers Bash or host execution')
      }
      return {isError: false, content: result}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'})])
  const machine = await compose(new MemoryStore(), [], 2, {load: compositionLoader(catalog, ['model'], runtime)})
  t.after(() => machine.close())
  for (const name of ['first', 'second']) {
    const consumer = buildComposition([{path: `${name}.md`, content: `---\n${stringify({name, description: 'Consume a shared skill', model: {select: {operation: 'generation'}}, tools: ['load']})}---\n[[guide]]`}],
      name, [], [], [{name: 'guide', bundle: bytes, export: 'sample'}])
    const prepared = await machine.prepare(consumer, ['model'])
    const execution = await machine.invoke(prepared, name, 'Read the skill', budget())
    assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'Read exact skill'})
  }
  assert.equal(requests, 6)
})

test('CLI and in-machine authoring produce the same release and execute it on a clean receiver', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-packages-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const source = code('echo', 'export default function(input) {return input}')
  const manifest = join(directory, 'package.yaml'), bundle = join(directory, 'echo.bundle')
  writeFileSync(join(directory, source.path), source.content)
  writeFileSync(manifest, stringify({kind: 'agent', ...metadata, ...{title: 'Echo', description: 'Return the supplied input.', entry: 'echo'}}))
  const built = await cli(['build', manifest, bundle])
  const host = await machineClient(t, join(directory, 'receiver.sqlite'))
  const admitted = await host.run('admit', bundle)
  assert.equal(admitted.root, built.root)
  const tools = new Development(developmentAccess(host.machine), [], {calls: 16, steps: 50, concurrency: 2, timeout: 20000}, new SystemClock(), [], {
    version: 'witness', maxBytes: bundleLimits.bytes,
    async read(path) {return {content: readFileSync(join(directory, path)), version: 'file-version'}},
    async list() {return [{name: source.path, type: 'file'}]},
  }).bindings
  async function execute(name: string, input: Json) {
    const binding = tools.find(tool => tool.id === name)!
    assert.ok('tool' in binding)
    return binding.tool.execute(input, {id: name, signal: signal()})
  }
  assert.deepEqual(await execute("machine.package.build", {manifest: 'package.yaml'}), {isError: false, content: admitted})
  assert.deepEqual(await execute("machine.package.import", {path: 'echo.bundle', format: 'bundle'}), {isError: false, content: admitted})
  const skillFile = join(directory, 'sample.skill')
  writeFileSync(skillFile, archive([{name: 'sample/SKILL.md', content: skill()}]))
  const converted = await cli(['pack', skillFile, join(directory, 'sample.bundle'), '--format', 'skill', '--package', JSON.stringify(metadata)])
  assert.deepEqual(await execute("machine.package.import", {path: 'sample.skill', format: 'skill', package: metadata}), {isError: false, content: {root: converted.root}})
  assert.equal((await execute("machine.package.import", {path: 'sample.skill', version: 'stale', format: 'skill', package: metadata})).isError, true)
  assert.deepEqual(host.machine.installations, [])
  const prepared = await host.run('prepare', built.root, '--permissions', '[]')
  const invoked = await host.run('invoke', prepared.root, 'echo', '--request-id', 'package-test', '--input', '"READY"')
  assert.deepEqual((await host.run('wait', invoked.executionId)).outcome, {status: 'completed', content: 'READY'})
  assert.deepEqual(host.machine.selections, [])
  assert.deepEqual(readFileSync(bundle), Buffer.from(await buildFile(manifest)))
})
