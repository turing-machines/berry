import {modelDefaults, modelConnection} from '../../composition/model-defaults.ts'
import {Logger} from '../../utils/log.ts'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {parse} from 'yaml'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {models} from '../../composition/models.ts'
import {buildFile} from '../../composition/build.ts'
import {machineTool} from '../../composition/machine-description.ts'
import {userProfileTool} from '../../composition/user-profile.ts'
import {contextTool} from '../../composition/context.ts'
import {instanceTools} from '../../composition/instance.ts'
import {Communication} from '../../composition/communication.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {htmlRenderer, jsonRenderer} from '../../composition/ui-renderers.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {HiggsfieldComponent} from '../../components/higgsfield/component.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Agents} from '../../machine/agents.ts'
import {Usage} from '../../machine/usage.ts'
import type {CodeRuntime} from '../../machine/code.ts'
import type {ModelCatalog} from '../../machine/models/catalog.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {CompositionLoader} from '../../machine/installations.ts'

export const permissionSubjects = ['assistant', 'agent-builder', 'video-studio'] as const
export type PermissionSubject = typeof permissionSubjects[number]
export const permissionModels = ['configured', 'luna', 'haiku', 'opus'] as const
export type PermissionModel = typeof permissionModels[number]

// Unmodified public packages and real provider requests. Only the unrelated
// external operations and provider connection observation are controlled. The
// conversation must discover access and author its own UI; no reply is injected.
export async function permissionConversation(subject: PermissionSubject, credential: string, budgetUSD: string,
  code: CodeRuntime & {close(): Promise<void>}, send: typeof fetch = fetch, model: PermissionModel = 'configured', log = Logger.silent()) {
  assert.ok(permissionSubjects.includes(subject))
  assert.ok(permissionModels.includes(model))
  const clock = new SystemClock(), effects: string[] = [], requests: {model: string; at: string; status: number}[] = []
  const assembly = parse(readFileSync(new URL('../../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'))
  const manifestPath = fileURLToPath(new URL(`../../bundles/${subject}/package.yaml`, import.meta.url))
  const manifest = parse(readFileSync(manifestPath, 'utf8'))
  const external: string[] = [...new Set<string>([...assembly.permissions.map((id: string) => modelConnection(id)), ...manifest.requires ?? []])]
    .filter(id => !id.startsWith('openrouter-'))
  // Public packages also contain constrained classification routines. Preserve
  // their declared capability requirements when selecting another chat model.
  const connections = model === 'configured' ? [modelDefaults.generation.stream, modelDefaults.generation.request, modelDefaults.classification]
    : model === 'opus' ? ['openrouter-opus-5.5-stream', 'openrouter-opus-5.5', modelDefaults.classification]
    : model === 'haiku' ? ['openrouter-haiku-stream', 'openrouter-haiku', modelDefaults.classification]
    : ['openrouter-gpt-6-luna-routed-stream', 'openrouter-gpt-6-luna-routed', 'openrouter-gpt-6-luna-stream', modelDefaults.classification]
  const permissions = [...external, ...connections], ceiling = [...permissions, 'higgsfield.mcp']
  let ui!: UIHost, catalog!: ModelCatalog, usage!: Usage, native!: CompositionLoader, count = 0
  const load: CompositionLoader = (...args) => native(...args)
  load.describe = (read, root) => native.describe?.(read, root) ?? {}
  load.inspect = (...args) => {
    assert.ok(native.inspect)
    return native.inspect(...args)
  }
  const machine = await compose(new MemoryStore(), machine => {
    usage = new Usage(machine.state!, machine.revision, budgetUSD, log)
    catalog = models([new OpenRouterComponent()], {openrouter: credential}, async (url, init) => {
      assert.ok(++count <= 40, 'Finite permission-conversation inference allowance exhausted')
      const body = JSON.parse(String(init?.body))
      const response = await send(url, init)
      requests.push({model: body.model, at: new Date().toISOString(), status: response.status})
      return response
    }, connections, usage, connections)
    native = compositionLoader(catalog, ceiling, code, new Map([
      ['host.platform', process.platform], ['host.runtime', process.execPath], ['composition.workspace', '/permission-evaluation'],
    ]))
    ui = new UIHost(machine, clock, [htmlRenderer, jsonRenderer])
    // A conversation's router discovers agents and threads before each turn.
    // Reading them is no effect; starting or messaging work stays guarded below.
    const discovery = new Communication(machine, clock, ['machine.execution.list', 'machine.execution.inspect']).bindings
      .filter(binding => ['machine.execution.list', 'machine.execution.inspect'].includes(binding.id))
    const actual: Binding[] = [...catalog.bindings, ...ui.bindings, ...instanceTools(machine), ...discovery, userProfileTool(async () => ({})),
      contextTool({atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)}),
      machineTool(machine, {host: {platform: process.platform, architecture: process.arch, mode: 'local'}, environment: new Map(),
        components: async () => [{id: 'higgsfield', version: 1, selection: {package: HiggsfieldComponent.package,
          enabled: true, dependencies: {}, configuration: HiggsfieldComponent.package.defaults ?? {}}}],
        harnesses: async () => undefined, now: () => clock.now(),
        observations: () => [{id: 'higgsfield', revision: HiggsfieldComponent.package.revision, appliedVersion: 1, status: 'ready', capabilities: ['higgsfield.mcp'],
          details: [{status: 'observed', value: {connections: [{id: 'higgsfield', authorization: {status: 'ready'}, transport: {status: 'configured', probed: false}}]}}]}]}),
      {id: 'higgsfield.mcp', version: 'permission-evaluation', tool: {definition: {name: 'higgsfield.mcp', title: 'Higgsfield',
        description: 'Higgsfield media service. Provider sign-in is ready; this Tool requires a conversation grant.',
        input: {type: 'object', properties: {}, additionalProperties: false}}, execute: async () => {
        effects.push('higgsfield.mcp'); throw new Error('Status and permission questions must not dispatch provider operations')
      }}}]
    return [...actual, ...external.filter(id => !actual.some(binding => binding.id === id)).map(id => ({id, version: 'permission-evaluation',
      ...(id === 'machine.instance.present' ? {port: {input: false, output: true, limits: {messages: 1, bytes: 8192, pending: 1}}} : {}), tool: {
      definition: {name: id.replaceAll(/[^a-zA-Z0-9_-]/g, '_'), description: 'Unrelated operation: '+id}, execute: async () => {
        effects.push(id); throw new Error('Unexpected external operation in a permission discussion: '+id)
      },
    }}))]
  }, 2, {clock, load, log})
  const limits = {calls: 96, steps: 256, concurrency: 2, timeout: 600000}
  try {
    const root = await machine.prepare(await buildFile(manifestPath, external), permissions)
    const prepared = machine.installations.find(item => item.root === root)!
    assert.equal(prepared.available, true, prepared.reason)
    await machine.selectInstallation(subject, 0, root)
    const agents = new Agents(machine, {limits}, clock)
    const agent = agents.list()[0]!, entry = prepared.installation.exports.find(item => item.target === agent.target)!
    const id = await agents.open(agent.id)
    return {machine, ui, clock, agents, entry, id, limits, usage, requests, effects, root,
      close: async () => {await ui.close(); await machine.close(); await code.close()}}
  } catch (error) {await ui.close(); await machine.close(); await code.close(); throw error}
}
