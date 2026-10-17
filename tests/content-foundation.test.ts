import {LocalComputerResource} from '../components/computer/resource.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile, mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {SourceCapture} from '../composition/build.ts'
import {Hosting} from '../composition/hosting.ts'
import {UIHost} from '../composition/ui-host.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {buildDirectory, readDirectory} from '../adapters/workspace/directory.ts'
import {programEntry, materializeProgram} from '../adapters/workspace/program.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {buildContentResources} from '../machine/content-resources.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {Compiler} from '../native/compile.ts'
import type {Service} from '../machine/services.ts'

test('incremental content linking validates retained edges and survives export and reopening', async t => {
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  t.after(() => machine.close())
  const first = await machine.retain({samples: 'original packet'})
  const root = await machine.retain({segments: [reference(first)], complete: false})
  const before = machine.revision
  await assert.rejects(machine.retain({segments: [reference('sha256:' + 'a'.repeat(64))]}), /Unresolved content reference/)
  assert.equal(machine.revision, before)
  assert.equal(await machine.retain({segments: [reference(first)], complete: false}), root)
  assert.equal(machine.revision, before)
  const exported = importBundle(await machine.export(root))
  assert.deepEqual(exported.memory.get(first), {samples: 'original packet'})
  await machine.close()
  const restored = await compose(new MemoryStore(await Array.fromAsync(store.read())), [], 1)
  t.after(() => restored.close())
  assert.deepEqual(await restored.value(root), {segments: [reference(first)], complete: false})
  assert.deepEqual(await restored.value(first), {samples: 'original packet'})
})

test('captured program entries are portable files, clean up privately and cannot escape their directory', async () => {
  const snapshot = readDirectory(buildDirectory({type: 'directory', children: [{name:'entry.js', value:{type:'file', executable:false, blob:Buffer.from('export default 1').toString('base64')}}]}))
  const bytes = snapshot.directory
  for (const path of ['', '../entry.js', '/entry.js', 'x/../entry.js', 'entry.js/other', 'entry\\js', 'absent']) assert.throws(() => programEntry(bytes, path, false))
  assert.throws(() => programEntry(bytes, 'entry.js', true), /executable/)
  // A wrong path names what the snapshot holds at that level instead of leaving the caller to guess.
  assert.throws(() => programEntry(bytes, 'server/entry.js', false),
    /absent from the retained directory: server\/entry\.js\. There is no "server" in the root of the snapshot, which contains: entry\.js\. .*does not repeat that directory's own name\. Nothing was started\./)
  const program = await materializeProgram(snapshot.read, snapshot.root, 'entry.js', false, new AbortController().signal)
  const {readFile} = await import('node:fs/promises')
  assert.equal(await readFile(program.entry, 'utf8'), 'export default 1')
  await program.close(); await program.close()
  await assert.rejects(readFile(program.entry), {code:'ENOENT'})
  await assert.rejects(materializeProgram(snapshot.read, snapshot.root, 'entry.js', false, AbortSignal.abort()))
})

test('content selection survives without a loader and never acquires executable capabilities', async t => {
  const store = new MemoryStore(), machine = await compose(store, [], 1)
  t.after(() => machine.close())
  const memory = new Memory(), root = memory.put({document: 'Independent content'})
  await machine.admit(exportBundle(memory, root))
  const selected = await machine.selectInstallation('document', 0, root)
  assert.deepEqual(selected, {id: 'document', version: selected.version, root})
  assert.deepEqual(machine.installations, [])
  await machine.close()
  const restored = await compose(new MemoryStore(await Array.fromAsync(store.read())), [], 1)
  t.after(() => restored.close())
  assert.deepEqual(restored.selections, [selected])
  assert.deepEqual(await restored.value(root), {document: 'Independent content'})
  await assert.rejects(restored.selectInstallation('absent', 0, 'sha256:' + 'a'.repeat(64)))
})

test('a non-native loader supplies static UI and HTTP hosting through the common description', async t => {
  const memory = new Memory(), resources = buildContentResources(memory, [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from('<h1>Independent format</h1>').toString('base64')}])
  const root = memory.put({kind: 'test-document', files: resources})
  const load: CompositionLoader = () => ({bindings: [], exports: []})
  load.describe = (read, root) => ({resources: (read(root) as {files: typeof resources}).files,
    interfaces: [{name: 'document', title: 'Document', fallback: 'Independent format', format: 'html', index: 'file:///index.html', actions: []}]})
  const machine = await compose(new MemoryStore(), [], 1, {load}), clock = new SystemClock()
  const ui = new UIHost(machine, clock), hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)])
  t.after(async () => {await hosting.services.close(); await ui.close(); await machine.close()})
  const prepared = await machine.prepare(exportBundle(memory, root), [])
  const selection = await machine.selectInstallation('document', 0, prepared)
  assert.equal(selection.root, root); assert.equal(selection.preparation, prepared)
  assert.equal((await ui.offers()).length, 1)
  const surface = await ui.launch(prepared, 'document', 'open')
  assert.match(await (await fetch(await ui.mount(surface, 'view'))).text(), /Independent format/)
  const serve = hosting.bindings.find(item => item.id === "machine.service.serve")!
  assert.ok('tool' in serve)
  const result = await serve.tool.execute({name: 'Document', root: prepared, index: 'file:///index.html'}, {id: "machine.service.serve", signal: new AbortController().signal})
  assert.equal(result.isError, false, JSON.stringify(result))
  const service = (await hosting.services.list())[0] as {observation: {url: string}}
  assert.match(await (await fetch(service.observation.url)).text(), /Independent format/)
  assert.equal(machine.executions.length, 0)
})

test('discovery and external catalogs do not reinterpret program files or redirect local calls', async t => {
  const path = await mkdtemp(join(tmpdir(), 'berry-sources-'))
  t.after(() => rm(path, {recursive: true, force: true}))
  await mkdir(join(path, 'server'))
  await writeFile(join(path, 'README.md'), '# Application documentation\n')
  await writeFile(join(path, 'server/index.js'), 'export const serve = () => import("node:http")')
  const source = (name: string, extra = '') => ({path: name + '.md', content: `---\nname: ${name}\ndescription: Test source\nlanguage: javascript\n${extra}---\nexport default () => null`})
  const main = source('main', 'tools: [helper]\n'), helper = source('library.helper')
  await writeFile(join(path, main.path), main.content)
  await writeFile(join(path, helper.path), helper.content)
  const found = (await new SourceCapture().sources(path)), compiler = new Compiler(found)
  assert.equal(found.some(file => file.path === 'README.md'), false)
  const before = compiler.compile('main', [], []), after = compiler.compile('main', [], ['helper', 'main'])
  assert.deepEqual(after.routines, before.routines)
  assert.deepEqual(after.requirements, [])
  assert.deepEqual(buildComposition(found, 'main'), buildComposition([main, helper], 'main'))
  const library = buildComposition([source('imported')], null, ['imported'])
  const captured = importBundle(buildComposition([main, helper], 'main', [], [], [{name:'helper', export:'imported', bundle:library}]))
  assert.equal(readComposition(ref => captured.memory.get(ref), captured.root).routines.length, 1, 'An explicit import alias wins over an unrelated short-name fallback')
  assert.throws(() => buildComposition([main, helper], 'main', [], [], [{name:'helper', bundle:library}]), /not callable/)
  const runtime = new JavaScript()
  const external = ['helper', 'main'].map(id => ({id, version: 'test', tool: {definition: {name: id, description: 'Unrelated resource'}, execute: async () => ({isError: false, content: null})}}))
  const machine = await compose(new MemoryStore(), external, 1, {load: compositionLoader(new ModelCatalog([]), ['helper', 'main'], runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  await machine.prepare(buildComposition(found, 'main'), [])
})

test('a transferred composition retains program files, starts independent services and attaches only by explicit scope', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-program-test-')), workspace = new Workspace(directory), runtime = new JavaScript(), clock = new SystemClock()
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  const port = (server.address() as {port: number}).port
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  const script = `const http = require('node:http'); const fs = require('node:fs');
fs.writeFileSync('working.txt', 'Retained working data');
http.createServer((req,res) => res.end('<h1>Captured application</h1>')).listen(Number(process.argv[2]), '127.0.0.1');`
  const program = buildDirectory({type: 'directory', children: [{name: 'server.cjs', value: {type: 'file', executable: false, blob: Buffer.from(script).toString('base64')}}]})
  const bytes = buildComposition([{path: 'entry.md', content: `---
name: entry
description: Pass captured program identity to the resident owner.
language: javascript
port: {input: true, output: true, limits: {messages: 16, bytes: 8192, pending: 4}}
next:
  to: resident
  input:
    program: !ref files
    command: $.input.command
    port: $.input.port
---
export default input => input
`}, {path: 'resident.md', content: `---
name: resident
description: Own the explicitly attached process view while waiting for input.
language: javascript
tools: [machine.service.start]
port: {input: true, output: true, limits: {messages: 16, bytes: 8192, pending: 4}}
---
export default async (input, tools, context) => {
  const service = await tools["machine.service.start"]({name: 'Captured application', command: input.command,
    program: {root: input.program, entry: 'server.cjs'}, args: [String(input.port)],
    url: 'http://127.0.0.1:' + input.port + '/', scope: 'instance'});
  context.emit(service);
  await context.receive();
  return service;
}
`}], 'entry', [], ["machine.service.start"], [{name: 'files', bundle: program}])
  const graph = importBundle(bytes), programRoot = importBundle(program).root
  assert.ok(graph.memory.has(programRoot))
  assert.equal(readComposition(ref => graph.memory.get(ref), graph.root).routines.length, 2)
  let hosting!: Hosting
  const machine = await compose(new MemoryStore(), machine => {
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock), new ProcessServiceDriver(machine, clock, workspace, new LocalComputerResource('computer', process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {}, clock))])
    return hosting.bindings
  }, 2, {load: compositionLoader(new ModelCatalog([]), ["machine.service.start"], runtime)})
  t.after(async () => {await hosting.services.close(); await machine.close(); await runtime.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  const prepared = await machine.prepare(bytes, ["machine.service.start"])
  const execution = await machine.invoke(prepared, 'entry', {command: process.execPath, port}, {calls: 8, steps: 32, concurrency: 2, deadline: Date.now() + 15000})
  const running = machine.run(execution)
  running.catch(() => {})
  let services: readonly unknown[] = []
  for (let i = 0; i < 200; i++) {
    services = await hosting.services.list()
    if ((services[0] as Service | undefined)?.status === 'running') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const service = services[0] as Service
  assert.equal(service?.status, 'running', JSON.stringify(machine.inspect(execution)))
  assert.equal(service.instanceId, execution)
  assert.ok(importBundle(await machine.export()).memory.has(programRoot))
  let response: Response | undefined
  for (let i = 0; i < 100 && !response; i++) {
    response = await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)
    if (!response) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.match(await response!.text(), /Captured application/)
  assert.equal((await workspace.read('working.txt', new AbortController().signal)).content, 'Retained working data')
  await machine.send(execution, {id: 'finish', content: null})
  assert.equal((await running).status, 'completed')
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200, 'Ending the creator does not stop an independent service')
  await hosting.services.stop(service.id)
  assert.equal((await workspace.read('working.txt', new AbortController().signal)).content, 'Retained working data')
})
