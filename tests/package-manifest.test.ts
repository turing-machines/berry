import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {stringify, parse} from 'yaml'
import {readManifest} from '../composition/manifest.ts'
import {buildFile, buildManifest, localBuildInput, workspaceBuildInput} from '../composition/build.ts'
import {Distribution, distribution} from '../composition/distribution.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildHostedAssembly} from '../composition/hosted-assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {readComponentPackage} from '../components/package.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import type {ComponentSnapshot} from '../machine/components.ts'

const metadata = {name: 'example/portable', version: 'one'}
const component = {program: './program', entry: 'entry.mjs', dependencies: [], capabilities: ['{id}.read'],
  presentation: {name: 'Portable reader', description: 'Controlled transfer witness', publisher: 'Example', family: 'data'},
  configuration: {type: 'object', properties: {label: {type: 'string'}}, required: ['label'], additionalProperties: false},
  defaults: {label: 'package default'}}
const limits = {calls: 4, steps: 12, concurrency: 1, timeout: 10000}
const network: typeof fetch = async () => {throw new Error('No external request is authorized')}

test('every shipped and example machine builds from package names and current package.yaml sources', async () => {
  const examples = (await readdir('examples/machines', {withFileTypes: true})).filter(item => item.isDirectory())
    .map(item => `examples/machines/${item.name}/machine.yaml`)
  for (const path of ['assemblies/machine.yaml', 'assemblies/assistant/machine.yaml', ...examples])
    await assert.doesNotReject(buildAssembly(path), path)
  await assert.doesNotReject(buildHostedAssembly(), 'hosted Assistant')
})

test('one package reader refuses machine state, ambiguous activation and malformed shipped declarations', () => {
  for (const value of [{package: metadata, component}, {kind: 'component', ...metadata, component, id: 'other'}, {package: metadata, permissions: []}, {package: metadata, packages: []},
    {package: metadata, component, agents: {reader: {title: 'Reader', description: 'Read', entry: 'read'}}},
    {component}, {kind: 'component', ...metadata, component: {module: '/outside.mjs#Component'}},
    {kind: 'component', ...metadata, component: {module: './component.mjs#Component', trusted: true}},
    {kind: 'component', ...metadata, component: {...component, module: './component.mjs#Component'}}]) assert.throws(() => readManifest(value))
  assert.deepEqual(readManifest({kind: 'component', ...metadata, component}), {kind: 'component', ...metadata, component})
})

test('distribution derives releases from manifests, preserves distinct component revisions and rejects duplicate metadata', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-package-catalog-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const manifest = join(directory, 'package.yaml'), index = join(directory, 'distribution.yaml')
  await writeFile(manifest, stringify({kind: 'library', ...metadata, exports: []}))
  await writeFile(index, stringify(['./package.yaml']))
  const first = await new Distribution(index).open()
  assert.deepEqual(first.bundles, ['example/portable@one'])
  await writeFile(manifest, stringify({kind: 'library', ...metadata, version: 'two', exports: []}))
  assert.deepEqual((await new Distribution(index).open()).bundles, ['example/portable@two'])
  assert.deepEqual(first.bundles, ['example/portable@one'], 'An opened catalog retains its captured metadata')
  await writeFile(index, stringify(['./package.yaml', './package.yaml']))
  assert.throws(() => new Distribution(index), /Duplicate distribution release/)
  await writeFile(index, stringify([{package: 'example/portable@one', manifest: './package.yaml'}]))
  assert.throws(() => new Distribution(index), /relative package manifest paths/)
  const locators = parse(await readFile('distribution.yaml', 'utf8')) as string[]
  assert.ok(locators.every(path => typeof path === 'string'))
  for (const path of locators) {
    const manifest = readManifest(parse(await readFile(resolve(path), 'utf8')))
    const selector = `${manifest.name}@${manifest.version}`
    if (manifest.component && 'module' in manifest.component) {
      const type = distribution.component(selector)!
      assert.ok(type, selector)
      assert.equal(distribution.selector(type.package.id, type.package.revision), selector)
      await assert.rejects(buildFile(resolve(path)), /trusted host distribution/)
    } else assert.equal(distribution.manifest(selector), resolve(path))
  }
  await buildFile('evals/fixtures/package-manifest/package.yaml')
  await buildFile('evals/fixtures/package-manifest/agent/package.yaml')
})

test('portable component source uses the common build path and survives transfer, source removal, user settings and removal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-manifest-transfer-'))
  const source = join(directory, 'source'), workspace = join(directory, 'workspace')
  await mkdir(join(source, 'program'), {recursive: true}); await mkdir(workspace)
  const manifest = join(source, 'package.yaml')
  await writeFile(manifest, stringify({kind: 'component', ...metadata, component}))
  await writeFile(join(source, 'program', 'value.mjs'), 'export const value = "transferred bytes";\n')
  await writeFile(join(source, 'program', 'entry.mjs'), `import {Component} from './berry-sdk.mjs';
import {value} from './value.mjs';
export default class Reader extends Component {
  constructor(host, record) {super(record.id); this.label = record.selection.configuration.label;}
  start() {return {bindings: [{id: this.id + '.read', version: 'one', tool: {
    definition: {name: this.id + '.read', description: 'Read retained component code'},
    execute: async () => ({isError: false, content: {value, label: this.label}})
  }}]};}
}\n`)
  const bytes = await buildFile(manifest), files = new Workspace(source)
  t.after(() => files.close())
  assert.deepEqual(await buildManifest('package.yaml', workspaceBuildInput(files)), bytes, 'CLI and workspace builds capture identical program bytes')
  const {descriptor} = readComponentPackage(bytes, [])
  assert.equal(descriptor.id, metadata.name)
  assert.equal(descriptor.execution, 'host-module-v1')
  assert.equal(descriptor.revision, importBundle(bytes).root)
  await mkdir(join(source, 'agent'))
  await writeFile(join(source, 'agent', 'package.yaml'), stringify({kind: 'agent', name: 'example/consumer', version: 'one', title: 'Reader', description: 'Read the selected component', entry: 'read'}))
  await writeFile(join(source, 'agent', 'read.md'), '---\nname: read\ndescription: Read a transferred component\nlanguage: javascript\ntools: [portable.read]\n---\nexport default (input, tools) => tools["portable.read"](input)\n')
  const recipe = join(source, 'machine.yaml')
  const declaration = {packages: {'example/portable': {version: 'one', source: './package.yaml', trusted: true, config: {label: 'machine initial'}},
    'example/consumer': {version: 'one', source: './agent/package.yaml'}}, capabilities: ['portable.read'], permissions: ['portable.read'], entry: 'example/consumer', limits}
  await writeFile(recipe, stringify(declaration))
  const assembly = await buildAssembly(recipe)
  await writeFile(recipe, stringify({...declaration, packages: {'example/portable': {...declaration.packages['example/portable'], version: 'wrong'}}}))
  await assert.rejects(buildAssembly(recipe), /Selected name\/version does not match/)
  await writeFile(recipe, stringify({...declaration, entry: null, packages: {'example/portable': {version: 'one', source: './package.yaml'}}}))
  const untrusted = await buildAssembly(recipe)
  await rm(source, {recursive: true})
  let store = new MemoryStore()
  const open = async (bytes: Uint8Array) => {
    const host = await new HostComponents({workspace, state: join(directory, 'state'), environment: {}}, undefined, assemblyConfiguration(bytes)).open()
    try {return {host, ...await openAssembly(store, bytes, host, {}, network, host.code)}}
    catch (error) {await host.close(); throw error}
  }
  await assert.rejects(open(untrusted), /Explicitly trust/)
  store = new MemoryStore()
  let owner = await open(assembly)
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const snapshot = () => admin().read(AbortSignal.timeout(10000)) as Promise<ComponentSnapshot>
  const reopen = async () => {
    const records = await Array.fromAsync(store.read())
    await owner.host.close(); await owner.machine.close()
    store = new MemoryStore(records)
    owner = await open(assembly)
  }
  const accepted = owner.machine.selections.find(item => item.id === 'example/consumer')!.preparation!
  const work = await owner.machine.invoke(accepted, 'read', undefined, {...limits, deadline: Date.now() + 10000})
  const outcome = await owner.machine.run(work)
  assert.deepEqual(outcome, {status: 'completed', content: {value: 'transferred bytes', label: 'machine initial'}})
  const selected = (await snapshot()).selections.find(item => item.id === 'portable')!
  await admin().send({id: 'portable', version: selected.version, selection: {package: descriptor.id, revision: descriptor.revision,
    enabled: true, trusted: true, configuration: {label: 'user choice'}}}, AbortSignal.timeout(10000))
  await reopen()
  assert.equal(((await snapshot()).selections.find(item => item.id === 'portable')!.selection!.configuration as {label: string}).label, 'user choice')
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(work).outcome!), outcome)
  const current = (await snapshot()).selections.find(item => item.id === 'portable')!
  await admin().send({id: 'portable', version: current.version, selection: null}, AbortSignal.timeout(10000))
  await reopen()
  assert.equal((await snapshot()).selections.find(item => item.id === 'portable')!.selection, null)
  assert.ok(!(await snapshot()).activation.bindings.some(item => item.id === 'portable' && item.status === 'ready'))
  const denied = await owner.machine.invoke(accepted, 'read', undefined, {...limits, deadline: Date.now() + 10000})
    .then(id => owner.machine.run(id), error => ({status: 'failed', error: String(error)}))
  assert.equal(denied.status, 'failed', 'Retained historical Targets cannot execute a removed component')
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(work).outcome!), outcome)
})

test('component capture refuses unsupported files and invalid runtime declarations before publication', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-manifest-refusal-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await mkdir(join(directory, 'program'))
  const path = join(directory, 'package.yaml')
  await writeFile(path, stringify({kind: 'component', ...metadata, component}))
  await writeFile(join(directory, 'program', 'entry.mjs'), 'throw new Error("Build must never execute this module")')
  await buildFile(path)
  const cancelled = new AbortController()
  await assert.rejects(buildManifest(path, {...localBuildInput, async read(path, signal) {
    const file = await localBuildInput.read(path, signal)
    if (path.endsWith('entry.mjs')) cancelled.abort(new Error('Cancelled during the final program read'))
    return file
  }}, [], cancelled.signal), /Cancelled during the final program read/)
  await symlink(join(directory, 'program', 'entry.mjs'), join(directory, 'program', 'linked.mjs'))
  await assert.rejects(buildFile(path), /regular files/)
  await rm(join(directory, 'program', 'linked.mjs'))
  await writeFile(path, stringify({kind: 'component', ...metadata, component: {...component, capabilities: ['{id}.read', '{id}.read']}}))
  await assert.rejects(buildFile(path), /Invalid component package/)
})

test('declarative component manifests retain profile requirements and require receiving-host support', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-profile-manifest-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const path = join(directory, 'package.yaml')
  const component = {dependencies: [], services: {}, capabilities: {lookup: {profile: 'mcp',
    definition: {connection: 'docs', tools: ['read']}}}}
  await writeFile(path, stringify({kind: 'component', ...metadata, component}))
  const bytes = await buildFile(path)
  const {definition, descriptor} = readComponentPackage(bytes, distribution.profiles)
  assert.equal(definition.implementation, 'component-v1')
  assert.deepEqual(descriptor.capabilities, ['lookup'])
  assert.throws(() => readComponentPackage(bytes, []), /Unsupported component capability profile/)
  await writeFile(path, stringify({kind: 'component', ...metadata, component: {...component, capabilities: {lookup: {
    profile: 'mcp', definition: {connection: 'docs', tools: []}}}}}))
  const unsupported = await buildFile(path)
  assert.throws(() => readComponentPackage(unsupported, distribution.profiles), /distinct permitted tool names/,
    'Structural source capture cannot grant acceptance to an invalid receiving profile')
  await writeFile(path, stringify({kind: 'component', ...metadata, component: {...component, capabilities: {lookup: {
    profile: 'mcp', definition: {connection: 'docs', tools: ['read']}, service: 'undeclared'}}}}))
  await assert.rejects(buildFile(path), /Invalid component capability declaration/)
})

test('an agent package embeds its MCP icons from files beside package.yaml and refuses others', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-manifest-icons-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#f26d3d"/></svg>'
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  await writeFile(join(directory, 'icon.svg'), svg)
  await writeFile(join(directory, 'dark.png'), png)
  await writeFile(join(directory, 'fake.png'), svg)
  await writeFile(join(directory, 'main.md'), '---\nname: main\ndescription: Answer.\nlanguage: javascript\n---\nexport default () => "ready"\n')
  const manifest = (icons: unknown) => writeFile(join(directory, 'package.yaml'), stringify({kind: 'agent', name: 'example/iconic', version: '1',
    title: 'Iconic', description: 'An agent with its own icon.', entry: 'main', icons}))
  await manifest([{src: 'icon.svg', sizes: ['any']}, {src: 'dark.png', theme: 'dark'}])
  const {memory, root} = importBundle(await buildFile(join(directory, 'package.yaml')))
  const agent = (memory.get(root) as {agents: Record<string, {icons: unknown}>}).agents.iconic
  assert.deepEqual(agent!.icons, [{sizes: ['any'], src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')},
    {theme: 'dark', src: 'data:image/png;base64,' + png.toString('base64')}])
  await manifest([{src: 'fake.png'}])
  await assert.rejects(buildFile(join(directory, 'package.yaml')), /content is not image\/png/)
  for (const icons of [[{src: 'https://example.com/icon.png'}], [], [{src: 'icon.svg', theme: 'sepia'}]]) {
    await manifest(icons)
    await assert.rejects(buildFile(join(directory, 'package.yaml')), /icon/i)
  }
  assert.throws(() => readManifest({kind: 'library', ...metadata, icons: [{src: 'icon.svg'}]}), /Only an agent package declares/)
})
