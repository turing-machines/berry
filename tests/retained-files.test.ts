import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, readdir, appendFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {retainedFileTools} from '../adapters/workspace/retained-files.ts'
import {fileBytes, readFile as manifest, fileLimits, retainFile} from '../machine/files.ts'
import {Retained} from '../machine/memory/retained.ts'
import type {Tool} from '../machine/control/tool.ts'
import type {Json} from '../machine/memory/value.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildComposition} from '../native/build.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {FileContentComponent} from '../components/files/component.ts'

const signal = new AbortController().signal
const digest = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const metadata = {mediaType: 'application/octet-stream', filename: 'sample.bin'}

test('one retained reader handles bounded text and binary without accepting unrelated operands', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inspection-')), workspace = new Workspace(directory)
  const history = await History.open(new MemoryStore(), () => 'inspection')
  t.after(async () => {await workspace.close(); await history.close(); await rm(directory, {recursive: true, force: true})})
  const retain = (value: Json) => history.retain(value)
  const current = retainedFileTools('files', workspace, retain)
  assert.deepEqual(current.map(tool => tool.id), ['files.retain', 'files.read', 'files.export'])
  assert.deepEqual(retainedFileTools('reference', workspace, retain).map(tool => tool.id), ['reference.retain', 'reference.read', 'reference.export'])
  const binding = current.find(tool => tool.id === "files.read")!
  assert.ok('tool' in binding)
  const bytes = Buffer.concat([Buffer.from('é sample\n'), Buffer.alloc(4 * 1048576, 32)])
  const stored = await retainFile(retain, (async function* () {yield bytes})(), {...metadata, mediaType: 'text/plain'})
  const memory = new Retained(ref => history.value(ref), ref => history.has(ref), [stored.file.$ref]).reader
  const call = {id: 'read', signal, memory}
  const text = await binding.tool.execute({file: stored.file, length: 64}, call)
  assert.equal(text.isError, false)
  const content = text.content as any
  assert.equal(content.data, bytes.subarray(0, 64).toString('utf8'))
  assert.equal(content.range.next, 64); assert.equal(content.range.complete, false)
  assert.equal(content.sha256, digest(bytes)); assert.equal(content.range.sha256, digest(bytes.subarray(0, 64)))
  assert.ok(JSON.stringify(content).length < 1500, 'A 4 MiB file stays outside the model context')
  assert.equal((await binding.tool.execute({file: stored.file, length: 1}, call)).isError, true, 'No replacement for a split UTF-8 character')
  const binary = Buffer.from([0xff, 0, 1, 0xaa])
  const saved = await retainFile(retain, (async function* () {yield binary})(), metadata)
  const access = new Retained(ref => history.value(ref), ref => history.has(ref), [saved.file.$ref]).reader
  const inspected = (await binding.tool.execute({file: saved.file, encoding: 'hex'}, {...call, memory: access})).content as any
  assert.equal(inspected.data, 'ff0001aa'); assert.equal(inspected.range.bytes, 4)
  assert.equal(inspected.range.complete, true); assert.equal(inspected.range.next, null)
  assert.equal(inspected.range.sha256, digest(binary))
  assert.equal((await binding.tool.execute({file: saved.file}, {...call, memory: access})).isError, true)
  await assert.rejects(binding.tool.execute({file: saved.file}, call), /outside the captured/)
  assert.equal((await binding.tool.execute({file: stored.file, length: 65537}, call)).isError, true)
  const base64 = (await binding.tool.execute({file: stored.file, encoding: 'base64', offset: 65530, length: 65537}, call)).content as any
  assert.deepEqual(Buffer.from(base64.data, 'base64'), bytes.subarray(65530, 65530 + 65537))
  assert.equal(base64.encoding, 'base64')
  await assert.rejects(binding.tool.execute({file: stored.file, encoding: 'base64', length: fileLimits.chunkBytes + 1}, call), /maximum|1048576/)
  const empty = (await binding.tool.execute({file: stored.file, length: 0}, call)).content as any
  assert.equal(empty.data, ''); assert.equal(empty.range.bytes, 0); assert.equal(empty.bytes, bytes.length)
  assert.equal((await binding.tool.execute({file: stored.file, offset: bytes.length + 1}, call)).isError, true)
})

test('retained files survive source removal and History reopen, with scoped ranges and atomic export', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-retained-file-'))
  const db = join(directory, 'state.sqlite'), workspace = new Workspace(directory)
  let history = await History.open(new FileStore(db), () => 'file-machine')
  t.after(async () => {await history.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const bytes = Buffer.alloc(3 * fileLimits.chunkBytes + 13)
  for (let index = 0; index < bytes.length; index++) bytes[index] = (index * 13 + Math.floor(index / 4096)) % 256
  await writeFile(join(directory, 'input'), bytes)
  const tools = () => new Map(retainedFileTools('files', workspace, value => history.retain(value)).map(binding => [binding.id, (binding as {tool: Tool}).tool]))
  const result = await tools().get("files.retain")!.execute({path: 'input', ...metadata}, {id: 'capture', signal})
  assert.equal(result.isError, false)
  const data = result.content as {file: {$ref: string}; bytes: number; sha256: string}
  assert.equal(data.bytes, bytes.length); assert.equal(data.sha256, digest(bytes))
  assert.ok(JSON.stringify(result).length < 1000, 'A result contains metadata and authority, not its payload')
  await rm(join(directory, 'input'))
  await history.close()
  history = await History.open(new FileStore(db), () => 'different-origin-must-not-be-used')
  assert.equal(history.machineId, 'file-machine')
  const scoped = new Retained(ref => history.value(ref), ref => history.has(ref), [data.file.$ref]).reader
  const offset = fileLimits.chunkBytes - 10, length = 31
  const read = await tools().get("files.read")!.execute({file: data.file, encoding: 'base64', offset, length}, {id: 'range', signal, memory: scoped})
  assert.deepEqual(Buffer.from((read.content as {data: string}).data, 'base64'), bytes.subarray(offset, offset + length))
  const denied = new Retained(ref => history.value(ref), ref => history.has(ref), []).reader
  await assert.rejects(tools().get("files.read")!.execute({file: data.file}, {id: 'unrelated', signal, memory: denied}), /outside the captured/)
  const exported = await tools().get("files.export")!.execute({file: data.file, path: 'copy'}, {id: 'export', signal, memory: scoped})
  assert.equal(exported.isError, false)
  assert.deepEqual(await readFile(join(directory, 'copy')), bytes)
  assert.equal((await tools().get("files.export")!.execute({file: data.file, path: 'copy'}, {id: 'conflict', signal, memory: scoped})).isError, true)
  assert.deepEqual(await readFile(join(directory, 'copy')), bytes)
  assert.ok(!(await readdir(directory)).some(name => name.startsWith('.berry-file-')))
})

test('retained export owns checked binary replacement and refuses stale, oversized or changed destinations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-file-replacement-')), workspace = new Workspace(directory)
  const history = await History.open(new MemoryStore(), () => 'file-replacement')
  t.after(async () => {await workspace.close(); await history.close(); await rm(directory, {recursive: true, force: true})})
  const bytes = Buffer.from([0, 255, 128])
  const stored = await retainFile(value => history.retain(value), (async function* () {yield bytes})(), metadata)
  const memory = new Retained(ref => history.value(ref), ref => history.has(ref), [stored.file.$ref]).reader
  const binding = retainedFileTools('files', workspace, value => history.retain(value)).find(binding => binding.id === 'files.export')!
  assert.ok('tool' in binding)
  const publish = (input: Json) => binding.tool.execute(input, {id: 'publish', signal, memory})
  const first = await publish({file: stored.file, path: 'nested/data'})
  assert.equal(first.isError, false)
  assert.deepEqual(await readFile(join(directory, 'nested/data')), bytes)
  assert.equal((await publish({file: stored.file, path: 'nested/data'})).isError, true)
  await writeFile(join(directory, 'nested/data'), 'changed')
  assert.equal((await publish({file: stored.file, path: 'nested/data', version: digest(bytes)})).isError, true)
  assert.equal(await readFile(join(directory, 'nested/data'), 'utf8'), 'changed')
  assert.equal((await publish({file: stored.file, path: 'nested/data', version: digest(Buffer.from('changed'))})).isError, false)
  assert.deepEqual(await readFile(join(directory, 'nested/data')), bytes)
  await assert.rejects(workspace.restoreFile('nested/data', (async function* () {
    yield bytes
    await writeFile(join(directory, 'nested/data'), 'external change')
  })(), stored.manifest, signal, digest(bytes)), /version|changed/i)
  assert.equal(await readFile(join(directory, 'nested/data'), 'utf8'), 'external change')
  // A replacement's size refuses nothing: a large file replaces a large file.
  const large = Buffer.alloc(3 * 1048576 + 17, 'video '), larger = Buffer.alloc(5 * 1048576 + 3, 'frame ')
  await writeFile(join(directory, 'nested/data'), large)
  const replacement = {bytes: larger.length, sha256: digest(larger)}
  assert.deepEqual(await workspace.restoreFile('nested/data', (async function* () {yield larger})(), replacement, signal, digest(large)),
    {path: 'nested/data', bytes: larger.length, version: digest(larger)})
  assert.deepEqual(await readFile(join(directory, 'nested/data')), larger)
  await assert.rejects(workspace.restoreFile('nested/data', (async function* () {yield large})(), {bytes: large.length, sha256: digest(large)},
    signal, digest(large)), /Version conflict/)
  assert.equal((await publish({file: stored.file, path: '../escape'})).isError, true)
})

test('interrupted and changed captures retain no complete file manifest', async t => {
  const history = await History.open(new MemoryStore(), () => 'partial-file')
  const directory = await mkdtemp(join(tmpdir(), 'berry-partial-file-')), workspace = new Workspace(directory)
  t.after(async () => {await history.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const accept = (value: Json) => history.retain(value)
  await assert.rejects(retainFile(accept, (async function* () {yield Buffer.alloc(fileLimits.chunkBytes); throw new Error('source lost')})(), metadata), /source lost/)
  await writeFile(join(directory, 'changing'), Buffer.alloc(fileLimits.chunkBytes + 3))
  const source = workspace.stream('changing', fileLimits.bytes, signal)
  await assert.rejects(retainFile(accept, (async function* () {
    yield (await source.next()).value!
    await appendFile(join(directory, 'changing'), 'changed')
    yield* source
  })(), metadata), /changed during capture/)
  for (const root of history.roots) assert.equal(typeof await history.value(root), 'string', 'Only unlinked chunks can remain after failure')
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(retainFile(accept, (async function* () {yield Buffer.from('data')})(), metadata, cancelled.signal))
})

test('corrupt file metadata cannot publish an exported file; empty files and bounded readers are explicit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-file-integrity-')), workspace = new Workspace(directory)
  const history = await History.open(new MemoryStore(), () => 'file-integrity')
  t.after(async () => {await history.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const stored = await retainFile(value => history.retain(value), (async function* () {yield Buffer.from('real bytes')})(), metadata)
  const memory = {get: (ref: string) => history.value(ref)}
  await assert.rejects(workspace.restoreFile('broken', fileBytes(memory, stored.manifest), {...stored.manifest, sha256: 'sha256:' + '0'.repeat(64)}, signal), /digest/)
  assert.deepEqual(await readdir(directory), [])
  await assert.rejects(Array.fromAsync(fileBytes(memory, stored.manifest, 0, 100)), /range/)
  assert.throws(() => manifest({...stored.manifest, bytes: fileLimits.bytes + 1}), /manifest/)
  assert.throws(() => manifest({...stored.manifest, filename: '../unsafe'}), /manifest/)
  const empty = await retainFile(value => history.retain(value), (async function* () {})(), metadata)
  assert.equal(empty.manifest.sha256, digest(Buffer.alloc(0)))
  await workspace.restoreFile('empty', fileBytes(memory, empty.manifest), empty.manifest, signal)
  assert.equal((await readFile(join(directory, 'empty'))).length, 0)
})

test('file digests describe retained chunks even when a supplier mutates a borrowed input buffer during admission', async t => {
  const history = await History.open(new MemoryStore(), () => 'mutable-supplier')
  t.after(() => history.close())
  const input = Buffer.alloc(2 * fileLimits.chunkBytes, 17)
  let chunks = 0
  const stored = await retainFile(async value => {
    const root = await history.retain(value)
    if (typeof value === 'string' && ++chunks === 1) input.fill(29)
    return root
  }, (async function* () {yield input})(), metadata)
  const retained = Buffer.concat(await Array.fromAsync(fileBytes({get: ref => history.value(ref)}, stored.manifest)))
  assert.equal(retained[0], 17); assert.equal(retained[fileLimits.chunkBytes], 29)
  assert.equal(stored.manifest.sha256, digest(retained))
})

test('the optional file package composes native consumers while existing Computer Targets and grants remain exact', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-file-component-')), state = join(directory, 'state.sqlite')
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, "capabilities:\n  - computer.read_text\npackages:\n  berry/local-computer:\n    version: \"3\"\nentry: null\npermissions:\n  - computer.read_text\nlimits:\n  calls: 8\n  steps: 16\n  concurrency: 2\n  timeout: 10000\n")
  const assembly = await buildAssembly(declaration)
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, assemblyConfiguration(assembly)).open()
    return {host, ...await openAssembly(state, assembly, host, {}, fetch, host.code)}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const originalTarget = owner.machine.targets.find(target => target.id === "computer.read_text")!
  assert.ok(!LocalComputerComponent.package.capabilities.includes("files.retain"))
  const oldBundle = buildComposition([{path: 'old.md', content: "---\nname: old\ndescription: Existing workspace reader\nlanguage: javascript\ntools: [computer.read_text]\n---\nexport default (input, tools) => tools[\"computer.read_text\"](input)"}], 'old', [], ["computer.read_text"])
  const old = await owner.machine.prepare(oldBundle, ["computer.read_text"])
  await admin().send({id: 'files', version: 0, selection: {package: 'files', revision: FileContentComponent.package.revision, enabled: true}}, signal)
  await owner.host.close(); await owner.machine.close(); owner = await open()
  assert.deepEqual(owner.machine.targets.find(target => target.id === "computer.read_text"), originalTarget)
  assert.equal(owner.machine.installations.find(item => item.root === old)!.available, true)
  assert.ok(owner.machine.targets.some(target => target.id === "files.retain"))
  const permissions = ["files.retain", "files.read", "files.export"]
  const source = buildComposition([{path: 'files.md', content: `---
name: files
description: Pass retained file authority between native calls
language: javascript
tools: [files.retain, files.read, files.export]
---
export default async (input, tools) => {
  const stored = await tools['files.retain'](input)
  const read = await tools['files.read']({file: stored.file, encoding: 'base64', length: 5})
  await tools['files.export']({file: stored.file, path: 'copy'})
  return {file: stored.file, base64: read.data}
}`}], 'files', [], permissions)
  await owner.host.close(); await owner.machine.close(); owner = await open()
  await writeFile(join(workspace, 'source'), 'large files use scoped references')
  const root = await owner.machine.prepare(source, permissions)
  const id = await owner.machine.invoke(root, 'files', {path: 'source', ...metadata}, {calls: 5, steps: 16, concurrency: 1, deadline: Date.now() + 10000})
  const outcome = await owner.machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.equal((outcome.content as {base64: string}).base64, Buffer.from('large').toString('base64'))
  assert.equal(await readFile(join(workspace, 'copy'), 'utf8'), 'large files use scoped references')
  const again = await owner.machine.invoke(old, 'old', {path: 'source'}, {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.equal((await owner.machine.run(again)).status, 'completed')
  const previous = owner.machine.targets.filter(target => permissions.includes(target.id))
  await owner.host.close(); await owner.machine.close(); owner = await open()
  assert.deepEqual(owner.machine.targets.filter(target => permissions.includes(target.id)), previous)
  assert.ok(owner.machine.targets.some(target => target.id === "files.read"))
  assert.equal(owner.machine.installations.find(item => item.root === root)!.available, true)
  assert.equal(owner.machine.installations.find(item => item.root === old)!.available, true)
})
