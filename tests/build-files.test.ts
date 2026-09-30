import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Workspace } from '../adapters/workspace/workspace.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { compose } from '../composition/compose.ts'
import { developmentAccess } from '../composition/development.ts'
import { developmentTools } from '../composition/development.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { readComposition } from '../native/build.ts'
import { readResources } from '../machine/resources.ts'
import type { Json } from '../machine/memory/value.ts'
import { TestClock } from './helpers.ts'
import { buildAssembly, openAssembly } from '../composition/assembly.ts'
import { JavaScript } from '../adapters/code/javascript.ts'

const source = '---\nname: answer\ndescription: Exact authored code\nlanguage: javascript\n---\nexport default function(input) { return "from file" }'

test('build captures exact scoped file bytes through the ordinary compiler, without copying them into model arguments', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-build-files-'))
  mkdirSync(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace'))
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(async () => {await machine.close(); await workspace.close(); rmSync(directory, {recursive:true, force:true})})
  const signal = new AbortController().signal
  await workspace.write('main.md', source, undefined, signal)
  const text = '<h1>Exact UI 🌍</h1>\r\n'.repeat(2000)
  const bytes = Buffer.from([0, 128, 255, 10])
  await workspace.write('public/index.html', text, undefined, signal)
  writeFileSync(join(workspace.root, 'data.bin'), bytes)
  const bindings = developmentTools(developmentAccess(machine), [], {calls:4, steps:8, concurrency:1, timeout:10000},
    new TestClock(), [], {version: workspace.version, maxBytes: workspace.maxBytes, read: workspace.bytes.bind(workspace)})
  const build = bindings.find(binding => binding.id === 'build_agent')!
  assert.ok('tool' in build)
  const execute = (args: Json) => build.tool.execute(args, {id:'build', signal})
  const input = {sources:[{path:'main.md'}], entry:'answer', resources:[
    {uri:'file:///index.html', mimeType:'text/html', path:'public/index.html'},
    {uri:'file:///data.bin', mimeType:'application/octet-stream', path:'data.bin'},
  ]}
  const built = await execute(input)
  assert.equal(built.isError, false, JSON.stringify(built.content))
  const root = (built.content as {root:string}).root
  const inline = await execute({sources:[{path:'main.md',content:source}], entry:'answer', resources:[
    {uri:'file:///index.html', mimeType:'text/html', text},
    {uri:'file:///data.bin', mimeType:'application/octet-stream', blob:bytes.toString('base64')},
  ]})
  assert.deepEqual(inline, built, 'Both input routes produce identical graph identity and bytes')
  const oldVersion = (await workspace.bytes('public/index.html', signal)).version
  await workspace.write('public/index.html', 'Later edit', oldVersion, signal)
  const bundle = importBundle(await machine.export(root))
  const read = (ref: string) => bundle.memory.get(ref)
  const definition = readComposition(read, bundle.root)
  const resources = readResources(read, definition.definition.resources!)
  assert.equal(Buffer.from(resources.find(item => item.uri.endsWith('index.html'))!.blob, 'base64').toString(), text)
  assert.deepEqual(Buffer.from(resources.find(item => item.uri.endsWith('data.bin'))!.blob, 'base64'), bytes)
  const entry = '---\nname: modular\ndescription: Captured module\nlanguage: javascript\n---\nexport {default} from "./helper.mjs"'
  const helper = 'export default () => "captured dependency"'
  await workspace.write('modular.md', entry, undefined, signal)
  await workspace.write('helper.mjs', helper, undefined, signal)
  const modular = await execute({sources:[{path:'modular.md'},{path:'helper.mjs'}],entry:'modular'})
  assert.equal(modular.isError,false,JSON.stringify(modular.content))
  assert.deepEqual(modular,await execute({sources:[{path:'modular.md',content:entry},{path:'helper.mjs',content:helper}],entry:'modular'}))
  const moduleBundle=importBundle(await machine.export((modular.content as {root:string}).root))
  const captured=readComposition(ref=>moduleBundle.memory.get(ref),moduleBundle.root).routines[0]!
  assert.ok('code' in captured)
  assert.equal(captured.modules?.['helper.mjs'],helper)
  const before = machine.revision
  const fenced = ['one', 'two', 'three', 'four'].map(name => ({path: name + '.md',
    content: source.replace('name: answer', 'name: ' + name).replace('export default function', '```js\nexport default function') + '\n```'}))
  const rejected = await execute({sources: fenced, entry: 'one'})
  assert.equal(rejected.isError, true)
  for (const file of fenced) assert.ok(JSON.stringify(rejected.content).includes(file.path + ': JavaScript routine body is wrapped in a Markdown code fence'))
  assert.equal(machine.revision, before, 'All invalid sources are diagnosed before any bundle is admitted')
  const bounded = await execute({sources: Array.from({length: 20}, (_, index) => ({path: `${index}.md`, content: fenced[0]!.content})), entry: 'one'})
  assert.equal(bounded.isError, true)
  assert.match(JSON.stringify(bounded.content), /4 additional source errors omitted/)
  assert.equal(machine.revision, before)
  const cases = [
    {...input, resources:[{...input.resources[0]!, version:oldVersion}]},
    {...input, sources:[{path:'../private.md'}]},
    {...input, resources:[{...input.resources[0]!, text:'ambiguous'}]},
    {...input, resources:[{uri:'file:///missing.css',mimeType:'text/css'}]},
  ]
  writeFileSync(join(directory, 'private.md'), source)
  for (const args of cases) assert.equal((await execute(args)).isError, true)
  assert.equal(machine.revision, before, 'A failed capture admits no partial bundle')
  const unavailable = developmentTools(developmentAccess(machine), [], {calls:4,steps:8,concurrency:1,timeout:10000}, new TestClock())[0]!
  assert.ok('tool' in unavailable)
  assert.equal((await unavailable.tool.execute(input, {id:'no-files',signal})).isError, true)
  assert.notEqual(unavailable.version, build.version, 'File authority participates in accepted binding identity')
  if (process.platform !== 'win32') {
    symlinkSync(join(directory,'private.md'),join(workspace.root,'link.md'))
    assert.equal((await execute({...input,sources:[{path:'link.md'}]})).isError,true)
  }
})

test('the host assembly offers file capture to an authorized native caller through recorded Control calls', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-build-host-'))
  mkdirSync(join(directory, 'workspace'))
  const workspace = new Workspace(join(directory, 'workspace')), runtime = new JavaScript()
  const signal = new AbortController().signal
  await workspace.write('answer.md', source, undefined, signal)
  writeFileSync(join(directory, 'builder.md'), `---
name: builder
description: Build the supplied workspace source.
language: javascript
output: {type: object}
tools: [build_agent]
---
export default async function(input, tools) { return tools['build_agent']({sources:[{path:'answer.md'}],entry:'answer'}) }`)
  const path = join(directory, 'machine.yaml')
  writeFileSync(path, 'components: [build_agent]\nroutines: [builder.md]\nentry: builder\npermissions: [build_agent]\nlimits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}\n')
  const {machine, assembly} = await openAssembly(join(directory, 'state.sqlite'), buildAssembly(path), [], {},
    async () => {throw new Error('No inference required')}, runtime, new Map(),
    {version:workspace.version,maxBytes:workspace.maxBytes,read:workspace.bytes.bind(workspace)})
  t.after(async () => {await machine.close(); await runtime.close(); await workspace.close(); rmSync(directory,{recursive:true,force:true})})
  const id = await machine.start(assembly.entry!.target, undefined, assembly.entry!.permissions,
    {calls:4,steps:8,concurrency:1,deadline:Date.now()+10000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const bundle = importBundle(await machine.export((outcome.content as {root:string}).root))
  assert.equal(readComposition(ref=>bundle.memory.get(ref),bundle.root).definition.entry,'answer')
  const call = machine.inspect(id).calls.find(call=>call.target?.definition.name === 'build_agent')!
  assert.equal(call.outcome?.status,'completed')
  assert.match(call.target!.definition.description,new RegExp(String(workspace.maxBytes)))
})
