import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {stringify} from 'yaml'
import {buildFile} from '../composition/build.ts'
import {buildAssembly, openAssembly, startAssembly} from '../composition/assembly.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {readComposition} from '../native/build.ts'
import {packageContent} from '../machine/package.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Json} from '../machine/memory/value.ts'

const limits = {calls: 16, steps: 32, concurrency: 2, timeout: 30000}
const code = (name: string, body: string, tools: string[] = []) => `---\n${stringify({name, description: 'Manifest witness', language: 'javascript', ...(tools.length ? {tools} : {})})}---\n${body}`
const network: typeof fetch = async () => {throw new Error('No inference or dependency download is required')}
const graph = (bytes: Uint8Array) => {const found = importBundle(bytes), read = (ref: string) => found.memory.get(ref); return readComposition(read, packageContent(read, found.root).root)}
const manifest = (entry: string, extra: Record<string, unknown> = {}) => stringify({kind: 'agent', name: 'test/' + entry, version: '1', title: entry, description: 'Manifest witness', entry, ...extra})

test('source imports, private definitions and Tool contracts produce an exact portable closure', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-manifests-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const write = (path: string, text: string) => {mkdirSync(join(root, path, '..'), {recursive: true}); writeFileSync(join(root, path), text)}
  write('library/package.yaml', "kind: library\nname: test/library\nversion: \"1\"\nexports:\n  - double\n")
  write('library/arbitrary.md', code('double', 'export default input => input * 2'))
  write('library/private.md', code('hidden', 'export default () => null'))
  write('app/package.yaml', manifest('calculate', {imports: [{name: 'twice', manifest: '../library/package.yaml', export: 'double'}]}))
  write('app/unusual.md', code('calculate', 'export default async (input, tools) => tools.twice(input)', ['twice']))
  write('app/unused.md', code('unused', 'export default () => null', ['unknown_unused']))
  write('app/README.md', '# Not a definition')
  write('app/dangerous.mjs', 'throw new Error("Build must not execute source modules")')
  const bytes = await buildFile(join(root, 'app/package.yaml'))
  assert.deepEqual(graph(bytes).routines.map(item => item.definition.name), ['calculate'])
  assert.deepEqual(graph(bytes).definition.requirements, [])
  renameSync(join(root, 'app/unusual.md'), join(root, 'app/renamed.md'))
  assert.deepEqual(await buildFile(join(root, 'app/package.yaml'), ['unused_host_tool']), bytes)
  write('app/package.yaml', manifest('calculate', {imports: [{name: 'twice', manifest: '../library/package.yaml', export: 'hidden'}]}))
  await assert.rejects(buildFile(join(root, 'app/package.yaml')), /not a public export/)
  write('app/package.yaml', manifest('calculate'))
  await assert.rejects(buildFile(join(root, 'app/package.yaml')), /build catalog/)
  assert.deepEqual(graph(await buildFile(join(root, 'app/package.yaml'), ['twice'])).definition.requirements, ['twice'])
  write('app/package.yaml', manifest('external_tool'))
  await assert.rejects(buildFile(join(root, 'app/package.yaml'), ['external_tool']), /exports require local/)
  write('app/package.yaml', manifest('twice', {imports: [{name: 'twice', manifest: '../library/package.yaml', export: 'double'}]}))
  await assert.rejects(buildFile(join(root, 'app/package.yaml')), /exports require local/)
  write('app/package.yaml', stringify({kind: 'library', name: 'test/cycle', version: '1', imports: [{name: 'cycle', manifest: 'package.yaml'}]}))
  await assert.rejects(buildFile(join(root, 'app/package.yaml')), /import cycle/)
  for (const invalid of [{entry: null}, {routines: ['renamed.md']}, {requirements: ['twice']}, {entry: 'calculate', onStart: []}]) {
    write('app/package.yaml', stringify(invalid))
    await assert.rejects(buildFile(join(root, 'app/package.yaml')), /manifest|Manifest/)
  }
})

test('assembly preinstallation and startup use ordinary selections, preserving removal and chosen revisions on reopen', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-preinstalled-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); rmSync(root, {recursive: true, force: true})})
  for (const name of ['first', 'second', 'data']) mkdirSync(join(root, name))
  writeFileSync(join(root, 'first/package.yaml'), manifest('welcome'))
  writeFileSync(join(root, 'first/not-main.md'), code('welcome', 'export default () => "original"'))
  writeFileSync(join(root, 'second/package.yaml'), manifest('worker'))
  writeFileSync(join(root, 'second/other.md'), code('worker', 'export default () => "worker"'))
  writeFileSync(join(root, 'data/package.yaml'), "kind: library\nname: test/library\nversion: \"1\"\nresources:\n  - uri: file:///note.txt\n    mimeType: text/plain\n    path: note.txt\n")
  writeFileSync(join(root, 'data/note.txt'), 'Retained data without execution')
  const declaration = join(root, 'host.yaml'), state = join(root, 'state.sqlite')
  writeFileSync(declaration, stringify({packages: {'test/welcome': {version: '1', source: './first/package.yaml'}, 'test/worker': {version: '1', source: './second/package.yaml'}, 'test/library': {version: '1', source: './data/package.yaml'}},
    entry: 'test/welcome', startup: true, permissions: [], limits}))
  const open = async () => openAssembly(state, await buildAssembly(declaration), [], {}, network, runtime)
  const first = await open()
  let oldRoot: string
  const startupIds: string[] = []
  try {
    assert.equal(first.machine.executions.length, 0, 'Preinstallation itself starts nothing')
    assert.deepEqual(first.machine.selections.map(item => item.id).sort(), ['test/library', 'test/welcome', 'test/worker'])
    oldRoot = first.machine.selections.find(item => item.id === 'test/welcome')!.root!
    const id = (await startAssembly(first.machine, first.assembly, Date.now()))!
    startupIds.push(id)
    assert.deepEqual(await first.machine.run(id), {status: 'completed', content: 'original'})
    const agents = new Agents(first.machine, {entry: first.assembly.entry, limits, executionId: id}, new SystemClock())
    assert.deepEqual(agents.list().map(item => item.name).sort(), ['welcome', 'worker'])
    assert.ok(agents.list().every(item => item.selection), 'Default startup membership comes from the same selections')
    const startup = agents.list().find(item => item.name === 'welcome')!
    assert.equal(startup.executionId, id, 'The installed entry points to its already opened startup')
    const selected = first.machine.selections.find(item => item.id === 'test/worker')!
    await first.machine.selectInstallation(selected.id, selected.version, null)
    assert.deepEqual(agents.list().map(item => item.name), ['welcome'])
  } finally {await first.machine.close()}
  writeFileSync(join(root, 'first/not-main.md'), code('welcome', 'export default () => "changed default"'))
  const second = await open()
  try {
    assert.equal(second.machine.selections.find(item => item.id === 'test/welcome')!.root, oldRoot)
    assert.equal(second.machine.selections.find(item => item.id === 'test/worker')!.root, null)
    const id = (await startAssembly(second.machine, second.assembly, Date.now()))!
    if (!startupIds.includes(id)) startupIds.push(id)
    assert.deepEqual(await second.machine.run(id), {status: 'completed', content: 'original'})
    const agents = new Agents(second.machine, {entry: second.assembly.entry, limits, executionId: id}, new SystemClock())
    const selected = second.machine.selections.find(item => item.id === 'test/welcome')!
    await second.machine.selectInstallation(selected.id, selected.version, null)
    assert.deepEqual(agents.list(), [], 'Removing startup membership takes effect before host restart')
    assert.throws(() => agents.startEntry(undefined, 'removed'), /No default entry is selected/)
  } finally {await second.machine.close()}
  const third = await open()
  try {
    assert.equal(await startAssembly(third.machine, third.assembly, Date.now()), startupIds[0], 'Removed startup keeps its original Home history')
    assert.equal(third.machine.executions.length, startupIds.length, 'No replacement starts after removal')
    const agents = new Agents(third.machine, {limits}, new SystemClock())
    assert.deepEqual(agents.list(), [])
    assert.deepEqual((await agents.instances()).items.map(item => item.id).sort(), startupIds.sort(), 'Retained startup work stays discoverable without a current startup pointer')
    for (const id of startupIds) assert.deepEqual((await agents.describe(id)).outcome, {status: 'completed', content: 'original'})
  }
  finally {await third.machine.close()}
})

test('unselected defaults never bind resources or change the accepted startup input contract', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-default-authority-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); rmSync(root, {recursive: true, force: true})})
  mkdirSync(join(root, 'app'))
  const source = join(root, 'app/launch.md'), manifest = join(root, 'app/package.yaml'), declaration = join(root, 'machine.yaml')
  writeFileSync(manifest, stringify({kind: 'agent', name: 'test/launch', version: '1', title: 'Launch', description: 'Startup witness', entry: 'launch'}))
  writeFileSync(source, code('launch', 'export default () => "accepted"'))
  writeFileSync(declaration, stringify({packages: {'test/launch': {version: '1', source: './app/package.yaml'}}, entry: 'test/launch', startup: true, permissions: [], limits}))
  const store = new MemoryStore()
  const initialBytes = await buildAssembly(declaration)
  const graph = importBundle(initialBytes)
  const colliding = graph.memory.put({...graph.memory.get(graph.root) as Record<string, Json>, capabilities: ['test/launch']})
  await assert.rejects(openAssembly(new MemoryStore(), exportBundle(graph.memory, colliding), [], {}, network, runtime), /names collide/)
  const first = await openAssembly(store, initialBytes, [], {}, network, runtime)
  const accepted = first.machine.selections[0]!
  await first.machine.close()
  // The host default now needs a model that this machine does not have. It is
  // still valid content, but must not replace or bind over an accepted revision.
  writeFileSync(source, '---\nname: launch\ndescription: New optional default\ninput: {type: string}\nmodel: {select: {operation: generation}}\n---\nRespond to the input.')
  const bytes = await buildAssembly(declaration)
  const secondStore = new MemoryStore(await Array.fromAsync(store.read()))
  const second = await openAssembly(secondStore, bytes, [], {}, network, runtime)
  try {
    assert.deepEqual(second.machine.selections, [accepted])
    assert.equal(second.assembly.bindings.length, 0, 'Host bindings never contain application definitions')
    const id = (await startAssembly(second.machine, second.assembly, Date.now()))!
    assert.deepEqual(await second.machine.run(id), {status: 'completed', content: 'accepted'})
    await second.machine.selectInstallation('test/launch', accepted.version, null)
    await second.machine.close()
    const third = await openAssembly(new MemoryStore(await Array.fromAsync(secondStore.read())), bytes, [], {}, network)
    try {
      assert.equal(third.machine.selections[0]!.root, null)
      assert.equal(await startAssembly(third.machine, third.assembly, Date.now()), id, 'Unavailable startup remains the retained Home instance')
      assert.equal(third.machine.executions.length, 1)
      assert.equal(third.machine.installations[0]!.available, false, 'Unavailable accepted resources remain an observation')
    } finally {await third.machine.close()}
  } finally {await second.machine.close()}
  await assert.rejects(openAssembly(new MemoryStore(), bytes, [], {}, network, runtime), /No configured model/)
})
