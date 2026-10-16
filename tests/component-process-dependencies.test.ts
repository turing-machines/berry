import {Services} from '../machine/services.ts'
import {ProcessServiceDriver} from '../components/computer/service.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Logger} from '../utils/log.ts'
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Component, ComponentScope} from '../machine/component.ts'
import type {ComponentContribution, BindingContext} from '../components/contracts.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {ACPComponent} from '../components/acp/component.ts'
import {ACPResource} from '../components/acp/resource.ts'
import {MCPComponent} from '../components/mcp/component.ts'
import type {MCPOptions} from '../components/mcp/connections.ts'
import {FFmpegComponent} from '../components/ffmpeg/component.ts'
import {ProcessResource, processExecutor} from '../machine/computer.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {targetOf} from '../machine/control/step.ts'
import {readACPConfiguration} from '../components/acp/configuration.ts'
import {httpMCP} from './fixtures/mcp.ts'

const clock = new SystemClock()

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-component-process-'))
  const workspace = new Workspace(root), secrets = new SecretVault(join(root, 'custody'))
  const host = {workspace, secrets, clock, state: join(root, 'state'), environment: {PATH: process.env.PATH ?? '',
    ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}}
  const events: string[] = []
  // This supplier implements the published Component contribution contract. It
  // deliberately has no ComputerComponent ancestry or public resource field.
  class Supplier extends Component<ComponentContribution> {
    #resource: LocalComputerResource | undefined
    constructor() {super('independent-process-supplier')}
    async start() {
      events.push('supplier.start')
      this.#resource = new LocalComputerResource(this.id, host.environment, clock, secrets, undefined, join(root, 'owners'), workspace)
      return {resources: [this.#resource], drivers: [new ProcessServiceDriver(binding.content, clock, workspace, this.#resource)]}
    }
    override async close() {events.push('supplier.close'); await this.#resource?.close()}
  }
  const supplier = new Supplier(), dependencies = new Map([['computer', supplier]])
  const scope = new ComponentScope([])
  const unavailable = async (): Promise<never> => {throw new Error('Unexpected admission during construction')}
  const binding: BindingContext = {machineId: 'dependency-witness',
    content: {admit: unavailable, retain: unavailable, export: unavailable, value: unavailable},
    state: {get: unavailable, set: unavailable, keys: () => []},
    inputs: {authorize: unavailable, accept: unavailable}}
  t.after(async () => {await scope.close(); await workspace.close(); await rm(root, {recursive: true, force: true})})
  return {root, host, supplier, dependencies, scope, binding, events}
}

test('MCP borrows its declared process service without requiring supplier inheritance', async t => {
  const f = await fixture(t), history = await History.open(new MemoryStore(), () => 'resident')
  let services: Services | undefined
  const supply = () => services ??= new Services(new State(history), f.scope.get(f.supplier).drivers!, clock, () => true, Logger.silent())
  t.after(async () => {await services?.close(); await history.close()})
  const component = new MCPComponent({...f.host, access: f.binding, services: supply}, {id: 'mcp', version: 1, selection: {package: MCPComponent.package,
    enabled: true, dependencies: {computer: f.supplier.id}, configuration: {servers: [{id: 'fixture', transport: 'stdio',
      command: process.execPath, args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))], tools: ['echo']}]}}}, f.dependencies)
  f.scope.add([component]); await f.scope.open()
  const contribution = f.scope.get(component), binding = contribution.bindings![0]!
  assert.ok('tool' in binding)
  assert.deepEqual(f.events, ['supplier.start'])
  for (const channel of contribution.channels ?? []) await channel.open?.()
  assert.equal(contribution.resources?.length, 1, 'Host activation warms the configured server before agent use')
  assert.equal(binding.tool.catalog!.list().length, 1)
  assert.equal((await services!.list() as any[])[0]!.temporary, undefined)
  await f.scope.close()
  assert.deepEqual(f.events, ['supplier.start', 'supplier.close'])
})

test('ACP captures the activated process resource, retained Targets and session discovery', async t => {
  const f = await fixture(t)
  const configuration = readACPConfiguration({runtime: {integrity: 'sha256:' + 'a'.repeat(64), candidate: {
    id: 'controlled', profile: 'controlled', title: 'Controlled peer', platform: process.platform,
    path: process.execPath, resolved: process.execPath, args: [], observation: {}}}, cwd: f.root, home: f.root, seconds: 5,
    session: {interaction: false, authentication: false, workspace: false, tools: false, attachments: false}})
  const component = new ACPComponent(f.host, {id: 'acp', version: 1, selection: {package: ACPComponent.package,
    enabled: true, dependencies: {computer: f.supplier.id}, configuration}}, f.dependencies)
  f.scope.add([component]); await f.scope.open()
  const supplied = f.scope.get(f.supplier).resources![0] as LocalComputerResource
  const expected = new ACPResource('acp', supplied, configuration, f.root, f.binding.state, undefined, clock, f.host.workspace)
  const bound = await f.scope.get(component).bind!(f.binding)
  t.after(async () => {await bound.close?.(); await expected.close()})
  assert.deepEqual(bound.value.bindings.map(targetOf), [expected.binding, expected.sessionBinding, expected.sessionsBinding, expected.historyBinding].map(targetOf))
  assert.deepEqual(f.events, ['supplier.start'])
})

test('current FFmpeg borrows an independent activated process scope without starting a process', async t => {
  const f = await fixture(t)
  const component = new FFmpegComponent(f.host, {id: 'editor', version: 1, selection: {package: FFmpegComponent.package,
    enabled: true, dependencies: {computer: f.supplier.id}, configuration: {ffmpeg: process.execPath, ffprobe: process.execPath}}}, f.dependencies)
  f.scope.add([component]); await f.scope.open()
  const bound = await f.scope.get(component).bind!({...f.binding, content: {...f.binding.content,
    retain: async () => {throw new Error('Activation must not retain processing results')}}})
  assert.deepEqual(bound.value.bindings.map(binding => binding.id), ['editor.sample', 'editor.probe', 'editor.render'])
  assert.deepEqual(f.events, ['supplier.start'])
})

test('FFmpeg reuses an executable digest while its file keeps the same stat identity', async t => {
  const first = await fixture(t), binary = join(first.root, 'media-executable'), cache = (f: typeof first) => f.host.state + '.media-executables.json'
  await writeFile(binary, 'original executable bytes')
  const start = async (f: typeof first) => {
    f.scope.add([new FFmpegComponent(f.host, {id: 'editor', version: 1, selection: {package: FFmpegComponent.package,
      enabled: true, dependencies: {computer: f.supplier.id}, configuration: {ffmpeg: binary, ffprobe: binary}}}, f.dependencies)])
    await f.scope.open()
    return JSON.parse(await readFile(cache(f), 'utf8'))[binary].digest as string
  }
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  assert.equal(await start(first), sha('original executable bytes'))
  // A stored digest for the unchanged file is used without reading its bytes.
  const second = await fixture(t), stored = JSON.parse(await readFile(cache(first), 'utf8'))
  stored[binary].digest = 'f'.repeat(64)
  await writeFile(cache(second), JSON.stringify(stored))
  assert.equal(await start(second), 'f'.repeat(64))
  // A changed file is read again.
  await writeFile(binary, 'replaced executable bytes')
  const third = await fixture(t)
  await copyFile(cache(second), cache(third))
  assert.equal(await start(third), sha('replaced executable bytes'))
})

test('a dependency cannot choose an ambiguous process scope or lend another supplier identity', async t => {
  const f = await fixture(t)
  class Process extends ProcessResource {
    readonly interfaces = [{name: 'berry.process', version: 1}]
    constructor(component: string, id: string) {super(component, id, component + '/' + id, 'controlled-process-v1')}
    async start(): Promise<never> {throw new Error('No process may start during dependency admission')}
  }
  for (const resources of [[], [new Process('different-owner', 'one')], [new Process('supplier', 'one'), new Process('supplier', 'two')]]) {
    class Supplier extends Component<ComponentContribution> {
      constructor() {super('supplier')}
      start() {return {resources}}
    }
    const supplier = new Supplier(), component = new FFmpegComponent(f.host,
      {id: 'editor', version: 1, selection: {package: FFmpegComponent.package, enabled: true, dependencies: {computer: supplier.id}, configuration: {ffmpeg: '/unused/ffmpeg', ffprobe: '/unused/ffprobe'}}},
      new Map([['computer', supplier]])), scope = new ComponentScope([component])
    await assert.rejects(scope.open(), /exactly one owned process resource/)
    await scope.close()
  }
})

test('FFmpeg refuses a durable-only process supplier before publishing direct launch tools', async t => {
  const f = await fixture(t)
  let launched = 0
  class DurableProcess extends ProcessResource {
    override get interfaces() {return [{name: 'berry.durable-host-process', version: 1}, {name: 'berry.process.environment', version: 1}]}
    constructor() {super('durable-supplier', 'process', 'durable-only', 'durable-only')}
    directory(path: string) {return f.host.workspace.directory(path)}
    async start(): Promise<never> {launched++; throw new Error('Direct launch is unsupported')}
  }
  class Supplier extends Component<ComponentContribution> {
    constructor() {super('durable-supplier')}
    start() {return {resources: [new DurableProcess()]}}
  }
  const supplier = new Supplier(), component = new FFmpegComponent(f.host, {id: 'editor', version: 1,
    selection: {package: FFmpegComponent.package, enabled: true, dependencies: {computer: supplier.id},
      configuration: {ffmpeg: process.execPath, ffprobe: process.execPath}}}, new Map([['computer', supplier]]))
  f.scope.add([component])
  await assert.rejects(f.scope.open(), /direct process execution/)
  assert.equal(launched, 0)
})

test('MCP requires the stdio driver; HTTP opens during construction and joins once at host readiness', {timeout: 5000}, async t => {
  const f = await fixture(t)
  class DurableProcess extends ProcessResource {
    readonly interfaces = [{name: 'berry.durable-host-process', version: 1}]
    constructor() {super('durable-supplier', 'process', 'durable-only', 'durable-only')}
  }
  const resource = new DurableProcess()
  assert.equal(processExecutor(resource), undefined)
  class Supplier extends Component<ComponentContribution> {
    constructor() {super('durable-supplier')}
    start() {return {resources: [resource]}}
  }
  const supplier = new Supplier(), dependencies = new Map([['computer', supplier]])
  const component = (servers: NonNullable<MCPOptions['servers']>) => new MCPComponent({...f.host, access: f.binding}, {id: 'mcp', version: 1,
    selection: {package: MCPComponent.package, enabled: true, dependencies: {computer: supplier.id}, configuration: {servers}}}, dependencies)
  f.scope.add([component([{id: 'stdio', transport: 'stdio', command: process.execPath, tools: ['echo']}])])
  await assert.rejects(f.scope.open(), /process service driver/)
  const remote = await httpMCP(t), started = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
  t.after(() => reply.resolve())
  remote.intercept((message, response) => {
    if (message.method !== 'initialize') return false
    started.resolve()
    void reply.promise.then(() => response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
      jsonrpc: '2.0', id: message.id, result: {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'controlled', version: '1'}},
    })))
    return true
  })
  const http = component([{id: 'remote', transport: 'http', url: remote.url, tools: ['*']}])
  const scope = new ComponentScope([http])
  t.after(() => scope.close())
  await scope.open()
  const supplied = scope.get(http), binding = supplied.bindings![0]!
  assert.ok('tool' in binding)
  await started.promise
  assert.deepEqual(binding.tool.catalog!.list(), [], 'Construction continues while acquisition is pending')
  reply.resolve()
  for (const channel of supplied.channels ?? []) await channel.open?.()
  assert.equal(supplied.bindings?.length, 2)
  assert.equal(binding.tool.catalog!.list().length, 3, 'Readiness waits for the original acquisition and catalog')
  assert.equal(supplied.resources?.length, 1)
  assert.equal(supplied.resources?.length, 1)
  assert.equal(remote.observed.initializations, 2, 'One fixture and one component session; no second acquisition at readiness')
  assert.equal(remote.observed.lists, 2, 'Each session discovers once; resource observation performs no IO')
})
