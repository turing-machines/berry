import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { directoryTools } from '../adapters/workspace/directories.ts'
import { buildDirectory, directoryLimits, readDirectoryValues } from '../adapters/workspace/directory.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import type { Json } from '../machine/memory/value.ts'
import { compose } from '../composition/compose.ts'
import { buildAssembly, openAssembly } from '../composition/assembly.ts'
import { HostComponents } from '../composition/components.ts'

const signal = new AbortController().signal
async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'berry-directory-')), root = join(directory, 'workspace')
  await mkdir(root)
  const workspace = new Workspace(root)
  const owners: { close(): Promise<void> }[] = []
  const own = <T extends { close(): Promise<void> }>(owner: T): T => { owners.push(owner); return owner }
  t.after(async () => {
    for (const owner of owners.reverse()) await owner.close()
    await workspace.close()
    await rm(directory, { recursive: true, force: true })
  })
  return { directory, root, workspace, own }
}
// A snapshot retained into a local Memory, the same owner a bundle would fill.
async function snapshot(workspace: Workspace, path: string, abort = signal) {
  const memory = new Memory(), captured = await workspace.capture(path, async value => memory.put(value), abort)
  return {...captured, memory, read: (ref: string) => memory.get(ref), bundle: exportBundle(memory, captured.root)}
}
async function project(root: string) {
  await mkdir(join(root, 'source/assets/empty'), { recursive: true })
  await writeFile(join(root, 'source/main.sh'), '#!/bin/sh\nprintf exact\n')
  await chmod(join(root, 'source/main.sh'), 0o700)
  await writeFile(join(root, 'source/assets/data.bin'), Buffer.from([0, 255, 128, 10, 42]))
  await writeFile(join(root, 'source/assets/copy.bin'), Buffer.from([0, 255, 128, 10, 42]))
}

test('directory capture retains a closed graph, preserves binary files and empty directories, and restores independent copies', async t => {
  const f = await fixture(t)
  await project(f.root)
  const captured = await snapshot(f.workspace, 'source'), decoded = readDirectoryValues(captured.read, captured.root)
  assert.deepEqual([captured.files, captured.directories, decoded.files, decoded.directories], [3, 3, 3, 3])
  assert.equal((await snapshot(f.workspace, 'source')).root, captured.root)
  const graph = importBundle(captured.bundle)
  const encoded = [...graph.memory.closure(graph.root)].map(ref => graph.memory.get(ref))
  assert.equal(encoded.filter(value => value === Buffer.from([0, 255, 128, 10, 42]).toString('base64')).length, 1)
  await writeFile(join(f.root, 'source/main.sh'), 'later content')
  await f.workspace.restore('restored', captured.read, captured.root, signal)
  assert.equal(await readFile(join(f.root, 'restored/main.sh'), 'utf8'), '#!/bin/sh\nprintf exact\n')
  assert.deepEqual(await readFile(join(f.root, 'restored/assets/data.bin')), Buffer.from([0, 255, 128, 10, 42]))
  assert.deepEqual(await readdir(join(f.root, 'restored/assets/empty')), [])
  if (process.platform !== 'win32') assert.equal((await stat(join(f.root, 'restored/main.sh'))).mode & 0o777, 0o700)
  assert.equal((await snapshot(f.workspace, 'restored')).root, captured.root)
  await assert.rejects(f.workspace.restore('restored', captured.read, captured.root, signal), /absent destination/)
  await assert.rejects(f.workspace.restore('../escape', captured.read, captured.root, signal), /leaves the workspace/)
  assert.deepEqual((await readdir(f.root)).sort(), ['restored', 'source'])
})

test('a file of any size is captured page by page, restored exactly and inspected from its manifest', async t => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'site'))
  const video = Buffer.alloc(3 * 1048576 + 1234)
  for (let index = 0; index < video.length; index++) video[index] = (index * 7919) % 251
  await writeFile(join(f.root, 'site/hero.mp4'), video)
  await writeFile(join(f.root, 'site/index.html'), '<video src="hero.mp4"></video>')
  const captured = await snapshot(f.workspace, 'site')
  assert.equal(captured.bytes, video.length + 30)
  const node = readDirectoryValues(captured.read, captured.root).directory.children.find(child => child.name === 'hero.mp4')!.value
  assert.ok(node.type === 'file' && 'file' in node && node.file.chunks.length === 4 && node.file.sha256 === 'sha256:' + createHash('sha256').update(video).digest('hex'))
  await f.workspace.restore('copy', captured.read, captured.root, signal)
  assert.deepEqual(await readFile(join(f.root, 'copy/hero.mp4')), video)
  assert.equal((await snapshot(f.workspace, 'copy')).root, captured.root)
  const machine = f.own(await compose(join(f.directory, 'machine.sqlite'), [], 1))
  const [retain, , inspect] = directoryTools('computer', f.workspace, {retain: value => machine.retain(value), value: root => machine.value(root)})
  assert.ok(retain && 'tool' in retain && inspect && 'tool' in inspect)
  const kept = (await retain.tool.execute({path: 'site'}, {id: 'retain-site', signal})).content as {root: string; bytes: number}
  assert.deepEqual([kept.root, kept.bytes], [captured.root, video.length + 30])
  const files = ((await inspect.tool.execute({root: kept.root}, {id: 'inspect-site', signal})).content as {files: {path: string; bytes: number; sha256: string}[]}).files
  assert.deepEqual(files.map(file => [file.path, file.bytes]), [['hero.mp4', video.length], ['index.html', 30]])
  assert.equal(files[0]!.sha256, createHash('sha256').update(video).digest('hex'))
})

test('a built directory keeps a small file inline and pages a large one, so roots of small files stay as they were', async t => {
  const f = await fixture(t)
  const small = Buffer.from('export default 1'), large = Buffer.alloc(2 * 1048576 + 5, 9)
  const bytes = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: small.toString('base64')}},
    {name: 'weights.bin', value: {type: 'file', executable: false, blob: large.toString('base64')}}]})
  const graph = importBundle(bytes), memory = new Memory()
  const inline = memory.put({type: 'file', blob: reference(memory.put(small.toString('base64'))), executable: false})
  assert.equal((graph.memory.get(graph.root) as {children: {value: {$ref: string}}[]}).children[0]!.value.$ref, inline, 'A small file is the same inline node as before')
  await f.workspace.restore('built', ref => graph.memory.get(ref), graph.root, signal)
  assert.deepEqual(await readFile(join(f.root, 'built/weights.bin')), large)
  assert.deepEqual(await readFile(join(f.root, 'built/entry.mjs')), small)
})

test('malformed paths, invalid graphs and repeated-edge expansion fail before directory publication', async t => {
  const f = await fixture(t)
  function bundle(names: readonly string[], blob = 'eA==', layers = 0) {
    const memory = new Memory(), file = memory.put({ type: 'file', blob: reference(memory.put(blob)), executable: false })
    let root = memory.put({ type: 'directory', children: names.map(name => ({ name, value: reference(file) })) })
    for (let count = 0; count < layers; count++) root = memory.put({ type: 'directory', children: [
      { name: 'a', value: reference(root) }, { name: 'b', value: reference(root) },
    ] })
    return exportBundle(memory, root)
  }
  const bad = [bundle(['..']), bundle(['a/b']), bundle(['a\\b']), bundle(['C:drive']), bundle(['NUL.txt']), bundle(['COM¹']),
    bundle(['trailing.']), bundle(['wild*']), bundle(['x', 'x']), bundle(['z', 'a']),
    ...['not base64', 'eB==', 'eAB=', 'eA'].map(blob => bundle(['file'], blob)), bundle(['file'], 'eA==', 17)]
  const memory = new Memory()
  bad.push(exportBundle(memory, memory.put({ implementation: 'composition-v1', secret: 'Not a directory' })))
  for (const bytes of bad) {
    const graph = importBundle(bytes)
    await assert.rejects(async () => f.workspace.restore('rejected', ref => graph.memory.get(ref), graph.root, signal))
  }
  assert.deepEqual(await readdir(f.root), [])
})

test('directory inspection reads retained file evidence without restoring files or exposing other content', async t => {
  const f = await fixture(t)
  await project(f.root)
  const machine = f.own(await compose(join(f.directory, 'machine.sqlite'), [], 1))
  const {root} = await f.workspace.capture('source', value => machine.retain(value), signal)
  await rm(join(f.root, 'source'), {recursive: true})
  const inspector = directoryTools('build_workspace', f.workspace, {
    value: root => machine.value(root), retain: async () => {throw new Error('Inspection must not retain content')},
  }).find(binding => binding.id === 'build_workspace.inspect_directory')!
  assert.ok('tool' in inspector)
  const revision = machine.revision
  const result = await inspector.tool.execute({root}, {id: 'inspect-snapshot', signal})
  assert.equal(result.isError, false)
  const content = result.content as {root: string; files: {path: string; bytes: number; sha256: string; executable: boolean}[]; directories: string[]; bytes: number}
  assert.equal(content.root, root)
  assert.deepEqual(content.directories, ['assets', 'assets/empty'])
  const data = Buffer.from([0, 255, 128, 10, 42])
  assert.deepEqual(content.files.slice(0, 2), ['assets/copy.bin', 'assets/data.bin'].map(path => ({path, bytes: 5,
    sha256: createHash('sha256').update(data).digest('hex'), executable: false})))
  assert.equal(content.files[2]!.path, 'main.sh')
  assert.equal(content.files[2]!.sha256, createHash('sha256').update('#!/bin/sh\nprintf exact\n').digest('hex'))
  assert.equal(content.bytes, content.files.reduce((sum, item) => sum + item.bytes, 0))
  assert.deepEqual(await readdir(f.root), [], 'Reading a retained snapshot cannot recreate its workspace')
  assert.equal(machine.revision, revision)
  const history = importBundle(await machine.export()).root
  await assert.rejects(inspector.tool.execute({root: history}, {id: 'not-a-directory', signal}), /directory/)
  await assert.rejects(inspector.tool.execute({root, path: 'unexpected'}, {id: 'mixed-subject', signal}), /Unexpected|Unsupported|additional/i)
})

test('capture refuses incomplete trees and cancellation without retaining partial content', async t => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'source'))
  await symlink(join(f.root, 'source'), join(f.root, 'source/link'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(snapshot(f.workspace, 'source'), /Links/)
  await rm(join(f.root, 'source/link'))
  let deep = 'source'
  for (let depth = 0; depth < directoryLimits.depth + 1; depth++) {
    deep += '/d'
    await mkdir(join(f.root, deep))
  }
  await assert.rejects(snapshot(f.workspace, 'source'), /depth limit/)
  await rm(join(f.root, 'source'), { recursive: true })
  await mkdir(join(f.root, 'source'))
  const valid = await snapshot(f.workspace, 'source'), abort = new AbortController()
  abort.abort()
  await assert.rejects(snapshot(f.workspace, 'source', abort.signal), /abort/i)
  await assert.rejects(async () => f.workspace.restore('cancelled', valid.read, valid.root, abort.signal), /abort/i)
  assert.deepEqual(await readdir(f.root), ['source'])
})

test('queued exports serialize with file mutations and refuse a competing destination', async t => {
  const f = await fixture(t)
  await project(f.root)
  const captured = await snapshot(f.workspace, 'source')
  const results = await Promise.allSettled([f.workspace.restore('target', captured.read, captured.root, signal), f.workspace.restore('target', captured.read, captured.root, signal)])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal((await snapshot(f.workspace, 'target')).root, captured.root)
  assert.ok((await readdir(f.root)).every(name => !name.startsWith('.berry-directory-')))
})

test('cancellation after staging leaves the destination absent and joins temporary-file cleanup', async t => {
  const f = await fixture(t)
  await project(f.root)
  const captured = await snapshot(f.workspace, 'source'), abort = new AbortController()
  const path = f.workspace.path.bind(f.workspace)
  let checks = 0
  f.workspace.path = async (...args) => {
    const target = await path(...args)
    if (++checks === 2) abort.abort()
    return target
  }
  await assert.rejects(f.workspace.restore('cancelled', captured.read, captured.root, abort.signal), /abort/i)
  assert.equal(abort.signal.aborted, true)
  assert.deepEqual(await readdir(f.root), ['source'])
})

test('machine-bound directory tools retain accepted content across reopening and transfer to another machine', async t => {
  const f = await fixture(t)
  await project(f.root)
  await writeFile(join(f.directory, 'main.md'), `---
name: snapshot
description: Invoke a permitted directory operation
language: javascript
input: {type: object}
output: {type: object}
tools: [computer.retain_directory, computer.export_directory]
---
export default async function(input, tools) { return tools[input.tool](input.args) }
`)
  await writeFile(join(f.directory, 'package.yaml'), "kind: agent\nname: test/snapshot\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: snapshot\n")
  const declaration = join(f.directory, 'assembly.yaml'), state = join(f.directory, 'machine.sqlite')
  await writeFile(declaration, "capabilities: [computer.retain_directory, computer.export_directory]\npackages: {berry/local-computer: {version: \"3\"}, test/snapshot: {version: \"1\", source: ./package.yaml}}\nentry: test/snapshot\npermissions: [computer.retain_directory, computer.export_directory]\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n")
  const installed = f.own(await new HostComponents({ workspace: f.root, state, environment: {} }).open()), bytes = await buildAssembly(declaration)
  const open = () => openAssembly(state, bytes, installed, {}, () => { throw new Error('No network') }, installed.code)
  let { machine, assembly } = await open()
  f.own(machine)
  const invoke = async (tool: string, args: Json) => {
    const id = await machine.start(assembly.entry!.target, { tool, args }, assembly.entry!.permissions,
      { calls: 2, steps: 4, concurrency: 1, deadline: Date.now() + 10000 })
    const result = await machine.run(id)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.equal(machine.inspect(id).calls[0]!.dispatched, true)
    return result.content as { root: string }
  }
  const imported = await invoke("computer.retain_directory", { path: 'source' })
  const retained = await machine.export(imported.root)
  await machine.close()
  await rm(join(f.root, 'source'), { recursive: true })
  const reopened = await open()
  machine = f.own(reopened.machine)
  assembly = reopened.assembly
  assert.deepEqual(await machine.export(imported.root), retained)
  await invoke("computer.export_directory", { path: 'reopened', root: imported.root })
  assert.equal((await snapshot(f.workspace, 'reopened')).root, imported.root)

  const recipient = await fixture(t), other = recipient.own(await compose(join(recipient.directory, 'machine.sqlite'), [], 1))
  await assert.rejects(other.export(imported.root))
  assert.equal(await other.admit(retained), imported.root)
  const binding = directoryTools('computer', recipient.workspace, { retain: value => other.retain(value), value: root => other.value(root) })[1]!
  assert.ok('tool' in binding)
  assert.equal((await binding.tool.execute({ path: 'received', root: imported.root }, { id: 'receive', signal })).isError, false)
  assert.equal((await snapshot(recipient.workspace, 'received')).root, imported.root)
  const historyRoot = importBundle(await other.export()).root
  await assert.rejects(binding.tool.execute({ path: 'history', root: historyRoot }, { id: 'wrong-type', signal }), /directory/)
  assert.deepEqual(await readdir(recipient.root), ['received'])
})

test('failed or uncertain content admission cannot return a successful import receipt', async t => {
  const f = await fixture(t)
  await project(f.root)
  const machine = f.own(await compose(join(f.directory, 'machine.sqlite'), [], 1))
  for (const uncertain of [false, true]) {
    const tools = directoryTools('computer', f.workspace, { value: root => machine.value(root), async retain(value) {
      if (uncertain) await machine.retain(value)
      throw new Error('Admission acknowledgement lost')
    } })
    const binding = tools[0]!
    assert.ok('tool' in binding)
    await assert.rejects(binding.tool.execute({ path: 'source' }, { id: 'capture', signal }), /acknowledgement/)
    // Retention stops at the first lost acknowledgement; no root is ever reported.
    await assert.rejects(machine.value((await snapshot(f.workspace, 'source')).root))
  }
})

test('host validation precedes storage and denied application grants publish no preparation or execution', async t => {
  const f = await fixture(t), state = join(f.directory, 'machine.sqlite'), declaration = join(f.directory, 'assembly.yaml')
  const installed = f.own(await new HostComponents({ workspace: f.root, state, environment: {} }).open())
  for (const component of ['missing', "computer.retain_directory"]) {
    await writeFile(declaration, `capabilities: [${component}]\nentry: ${component}\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n`)
    await assert.rejects(async () => openAssembly(state, await buildAssembly(declaration), installed, {}, fetch, installed.code), /not installed|entry/)
    assert.equal(existsSync(state), false)
  }
  await writeFile(join(f.directory, 'main.md'), "---\nname: snapshot\ndescription: Snapshot tool grant witness\nlanguage: javascript\ntools: [computer.retain_directory]\n---\nexport default function(input) { return null }\n")
  await writeFile(join(f.directory, 'package.yaml'), "kind: agent\nname: test/snapshot\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: snapshot\n")
  await writeFile(declaration, "capabilities: [computer.retain_directory]\npackages: {berry/local-computer: {version: \"3\"}, test/snapshot: {version: \"1\", source: ./package.yaml}}\nentry: test/snapshot\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n")
  await assert.rejects(openAssembly(state, await buildAssembly(declaration), installed, {}, fetch, installed.code), /grant|permission/)
  // Application admission must consult retained selections first. Opening
  // History is not acceptance, and a refused preparation cannot publish work.
  const observed = await compose(state, [], 1)
  try {
    assert.deepEqual(observed.installations, [])
    assert.deepEqual(observed.selections, [])
    assert.deepEqual(observed.executions, [])
  } finally {await observed.close()}
})
