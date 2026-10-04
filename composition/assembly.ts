import { developmentAccess } from './development.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseYaml } from '../utils/yaml.ts'
import { address, immutable } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import { Bindings } from '../machine/control/bindings.ts'
import type { Target } from '../machine/control/call.ts'
import { validateInput } from '../machine/control/tool-definition.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import type { Machine } from '../machine/machine.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { compositionLoader } from './native.ts'
import type { CompositionLoader } from '../machine/installations.ts'
import type { CodeRuntime } from '../machine/code.ts'
import { buildFile } from './build.ts'
import { models, parseModelCatalog, readModelCatalog, connectModels } from './models.ts'
import { compose } from './compose.ts'
import { developmentTools, developmentNames, type BuildFiles } from './development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Store } from '../machine/history/store.ts'
import type {ConfiguredExecutions} from './communication.ts'
import {Usage} from '../machine/usage.ts'
import type {MachineComponents} from './component-bindings.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import {modelProviders} from './model-providers.ts'

type Declaration = Readonly<{
  models?: Readonly<{ catalog: string; connections: readonly string[] }>
  components?: readonly string[]
  installations?: Readonly<Record<string, string>>
  entry: string | null
  startup?: true
  permissions: readonly string[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
}>

export type Assembly = Readonly<{
  bundle: Uint8Array
  catalog: ModelCatalog
  usage: Usage
  load: CompositionLoader
  bindings: readonly Binding[]
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true }> | undefined
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
  installations: readonly Readonly<{id: string; bundle: Uint8Array}>[]
  grants: readonly string[]
  entrySelection?: string
}>

type AssemblyDefinition = Readonly<{
  implementation: 'assembly-v1'
  models?: Reference
  components: readonly string[]
  installations: Readonly<Record<string, Reference>>
  entry: string | null
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
}>

const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
  && value.every(item => typeof item === 'string' && item.trim()) && new Set(value).size === value.length

function validateConfiguration(data: Pick<Declaration, 'entry' | 'startup' | 'permissions' | 'limits' | 'components'> & {
  installations?: Readonly<Record<string, unknown>>
}): void {
  if (data.entry !== null && (typeof data.entry !== 'string' || !data.entry.trim()) || !strings(data.permissions)
    || data.startup !== undefined && data.startup !== true
    || data.startup && data.entry === null
    || !data.limits || !hasKeys(data.limits, ['calls', 'concurrency', 'steps', 'timeout'])) throw new Error('Invalid assembly declaration')
  const { timeout, ...limits } = data.limits
  validateLimits({ ...limits, deadline: timeout }, 0)
  for (const id of Object.keys(data.installations ?? {})) if (data.components?.includes(id))
    throw new Error('Assembly installation and component names collide: ' + id)
}

export async function buildAssembly(path: string, providers: readonly ModelProvider[] = modelProviders): Promise<Uint8Array> {
  const data = immutable(parseYaml(readFileSync(path, 'utf8'), 'Invalid assembly YAML')) as Declaration
  if (!isObject(data)
    || Object.keys(data).some(key => !['models', 'components', 'installations', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || data.components !== undefined && !strings(data.components)
    || data.installations !== undefined && (!isObject(data.installations) || Object.entries(data.installations).some(([id, path]) =>
      !id.trim() || typeof path !== 'string' || !path.trim()))) throw new Error('Invalid assembly declaration')
  validateConfiguration(data)
  if (data.models !== undefined && (!data.models || !hasKeys(data.models, ['catalog', 'connections'])
    || typeof data.models.catalog !== 'string' || !data.models.catalog.trim()
    || !strings(data.models.connections) || !data.models.connections.length)) throw new Error('Invalid assembly model selection')

  const memory = new Memory()
  const relative = (file: string) => resolve(dirname(path), file)
  const catalog = data.models ? parseModelCatalog(readFileSync(relative(data.models.catalog), 'utf8'), data.models.connections, providers) : undefined
  const installations: Record<string, Reference> = Object.create(null)
  for (const [id, manifest] of Object.entries(data.installations ?? {})) {
    const content = importBundle(await buildFile(relative(manifest), data.components ?? []))
    memory.prepare(Array.from(content.memory.closure(content.root), ref => content.memory.get(ref))).publish()
    installations[id] = reference(content.root)
  }
  const root = memory.put({ implementation: 'assembly-v1',
    ...(catalog ? { models: reference(memory.put(catalog)) } : {}),
    components: data.components ?? [], installations, entry: data.entry,
    ...(data.startup ? { startup: true } : {}), permissions: data.permissions, limits: data.limits })
  return exportBundle(memory, root)
}

function readAssembly(bytes: Uint8Array) {
  const { memory, root } = importBundle(bytes)
  const data = memory.get(root) as AssemblyDefinition
  if (!isObject(data) || data.implementation !== 'assembly-v1'
    || Object.keys(data).some(key => !['implementation', 'models', 'components', 'installations', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || !strings(data.components) || !isObject(data.installations)
    || Object.entries(data.installations).some(([id, ref]) => !id.trim() || !isReference(ref))
    || data.models !== undefined && !isReference(data.models)) throw new Error('Bundle root is not an assembly')
  validateConfiguration(data)
  return { memory, data }
}

// Host construction uses the retained declaration before activating facilities.
// These names select contributions; they do not grant execution authority.
export function assemblyComponents(bytes: Uint8Array): readonly string[] {
  return Object.freeze([...readAssembly(bytes).data.components])
}

// Machine-bound capabilities receive the actual owner before native binding or
// installation recovery. No placeholder Tool can enter an accepted composition.
export async function openAssembly(path: string | Store, bytes: Uint8Array, installed: readonly Binding[] | MachineComponents, keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), files?: BuildFiles, budgetUSD?: string) {
  const content = readAssembly(bytes), { data, memory } = content
  const snapshot = new Map(environment)
  const providers = 'bind' in installed ? installed.providers ?? modelProviders : modelProviders
  const managed = 'bind' in installed && installed.managed === true
  if ('bind' in installed) installed.validate?.(data.components,
    data.entry === null || Object.hasOwn(data.installations, data.entry) ? undefined : data.entry)
  let assembly!: Assembly
  const bind = async (machine: Machine) => {
    // Only host Steps need a configured entry. Prepared applications are
    // discovered through selections by the ordinary communication owner.
    const configured: ConfiguredExecutions = {version: address({entry: data.entry, permissions: data.permissions}),
      entries: () => assembly?.entrySelection === undefined && assembly?.entry ? [{name: data.entry!, ...assembly.entry}] : []}
    const supplied = 'bind' in installed ? await installed.bind(machine, data.permissions, configured) : installed
    const ceiling = 'bind' in installed ? installed.permissions?.(machine) ?? data.permissions : data.permissions
    const unavailable = 'bind' in installed ? installed.unavailable?.(machine) ?? [] : []
    const activeProviders = 'bind' in installed ? installed.activeProviders?.(machine) ?? providers : providers
    const currentEnvironment = new Map([...snapshot, ...('bind' in installed ? installed.environment?.(machine) ?? [] : [])])
    const external = new Set([...supplied.filter(binding => 'tool' in binding).map(binding => binding.id),
      ...(data.models ? readModelCatalog(memory.get(data.models.$ref), undefined, providers).models.map(model => model.connection) : [])])
    const permissions = ceiling.filter(id => external.has(id) && !developmentNames.includes(id))
    const tools = data.components.some(id => developmentNames.includes(id))
      ? developmentTools(developmentAccess(machine), permissions, data.limits, new SystemClock(), permissions, files) : []
    const usage = new Usage(machine.state!, machine.revision, budgetUSD)
    assembly = bindAssembly(bytes, content, [...supplied, ...tools], usage, keys, send, runtime, currentEnvironment, providers, activeProviders, unavailable, managed, ceiling)
    return assembly.bindings
  }
  const load: CompositionLoader = (...args) => assembly.load(...args)
  load.describe = (read, root) => assembly.load.describe?.(read, root) ?? {}
  const options = {load}
  // Factories only assemble bindings. Validate their actual contracts using an
  // in-memory Machine before opening user storage; then bind the real owner.
  const release = (machine: Machine) => 'bind' in installed ? installed.release?.(machine) : undefined
  const open = async (storage: string | Store) => {
    let owner: Machine | undefined
    try {return await compose(storage, machine => {owner = machine; return bind(machine)}, data.limits.concurrency, options)}
    catch (error) {
      if (owner) try {await release(owner)} catch (cleanup) {throw new AggregateError([error, cleanup], 'Assembly binding and cleanup failed')}
      throw error
    }
  }
  if (!managed) {
    const candidate = await open(new MemoryStore())
    try {await release(candidate)} finally {await candidate.close()}
  }
  const machine = await open(path)
  try {
    assembly = await initializeAssembly(machine, assembly)
    return { machine, assembly }
  } catch (error) {
    try {await release(machine)} catch (cleanup) {throw new AggregateError([error, cleanup], 'Assembly initialization and cleanup failed')}
    throw error
  }
}

function bindAssembly(bytes: Uint8Array, { memory, data }: ReturnType<typeof readAssembly>, installed: readonly Binding[],
  usage: Usage,
  keys: Parameters<typeof models>[1], send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), providers: readonly ModelProvider[] = modelProviders,
  activeProviders = providers, unavailable: readonly string[] = [], managed = false, ceiling: readonly string[] = data.permissions): Assembly {

  const supplied = new Map(installed.map(binding => [binding.id, binding]))
  if (supplied.size !== installed.length) throw new Error('Duplicate installed component ID')
  const requested = (data.components ?? []).flatMap(id => {
    const binding = supplied.get(id)
    if (!binding && unavailable.includes(id)) return []
    if (!binding) throw new Error(`Component is not installed: ${id}`)
    return [binding]
  })
  // Managed installations publish their current catalog independently of the
  // distribution's initial contribution list. Existing execution grants stay exact.
  const code = managed ? installed : requested
  const declaredModels = data.models ? readModelCatalog(memory.get(data.models.$ref), undefined, providers) : undefined
  const missingModels = declaredModels?.models.filter(model => !activeProviders.some(provider => provider.id === model.provider)).map(model => model.connection) ?? []
  const catalog = declaredModels ? connectModels({...declaredModels, models: declaredModels.models.filter(model => !missingModels.includes(model.connection)),
    preference: declaredModels.preference.filter(id => !missingModels.includes(id))}, keys, send, true, usage, activeProviders) : new ModelCatalog([])
  // Content is prepared under the same scoped loader used by ordinary installs.
  // Host entry selection does not change a bundle's declared launcher or flow.
  const steps = new Set(code.filter(binding => !('tool' in binding)).map(binding => binding.id))
  const grants = ceiling.filter(id => !steps.has(id))
  const load = compositionLoader(catalog, ceiling, runtime, environment)
  const configured = new Bindings([...code, ...catalog.bindings])
  if (!managed && ceiling.some(id => !configured.has(id) && !unavailable.includes(id) && !missingModels.includes(id))) throw new Error('Assembly permission names an unavailable binding')
  const selected = data.entry !== null && Object.hasOwn(data.installations, data.entry)
  const entry = data.entry === null || selected ? undefined : configured.get(data.entry)?.target
  if (data.entry !== null && !selected && entry?.kind !== 'step') throw new Error('Assembly entry must name an installation or configured step')
  if (data.startup && entry) validateInput(entry.definition, undefined)
  return Object.freeze({ bundle: bytes.slice(), catalog, usage,
    load, grants, bindings: Object.freeze(configured.implementations),
    installations: Object.entries(data.installations).map(([id, ref]) => ({id, bundle: exportBundle(memory, ref.$ref)})),
    ...(selected ? {entrySelection: data.entry!} : {}),
    entry: entry === undefined ? undefined : immutable({target: entry.id, permissions: ceiling}),
    permissions: ceiling, limits: data.limits, ...(data.startup ? { startup: true as const } : {}) })
}

async function initializeAssembly(machine: Machine, assembly: Assembly): Promise<Assembly> {
  try {
    for (const item of assembly.installations) {
      // A selection (including a removal tombstone) is user-owned. Defaults only
      // initialize absent selections; opening a host never overwrites that choice.
      if (machine.selections.some(selection => selection.id === item.id)) continue
      const root = await machine.prepare(item.bundle, assembly.grants)
      await machine.selectInstallation(item.id, 0, root)
    }
    const selected = assembly.entrySelection === undefined ? undefined
      : machine.selections.find(item => item.id === assembly.entrySelection)
    const prepared = selected?.preparation ? machine.installations.find(item => item.root === selected.preparation) : undefined
    const entry = assembly.entrySelection === undefined ? assembly.entry
      : prepared?.available ? prepared.installation.exports.find(entry => entry.name === prepared.entry) : undefined
    if (prepared?.available && !entry) throw new Error('Assembly entry installation has no launcher')
    if (assembly.startup && entry) validateInput(machine.targets.find(target => target.id === entry.target)!.definition, undefined)
    return Object.freeze({...assembly, entry})
  } catch (error) { await machine.close(); throw error }
}

// Startup is host composition policy; its identity and continuation stay in History.
export async function startAssembly(machine: Machine, assembly: Assembly, now: number, updateConversations = false): Promise<string | undefined> {
  // A host Step update may retire its configured startup conversation.
  // Keep their terminal tips; only a user message requests continuation.
  if (updateConversations) {
    for (const execution of [...activeExecutions(machine)]) {
      const entry = assembly.bindings.find(binding => binding.id === execution.target.id)
      if (!execution.outcome && execution.parentCallId === null && assembly.startup && assembly.entry?.target === execution.target.id
        && entry && 'step' in entry && entry.resume
        && (execution.requestId?.startsWith('startup:') || execution.requestId?.startsWith('conversation:')
          || execution.requestId?.startsWith('instance:') || execution.previousExecutionId)
        && address(execution.target) !== address(targetOf(entry))) await machine.cancel(execution.id)
    }
  }
  checkAssembly(machine, assembly)
  await machine.admit(assembly.bundle)
  if (!assembly.startup || !assembly.entry) return undefined
  let initial: string | undefined, cursor = 0
  for (;;) {
    const page = machine.queries.list({ target: assembly.entry.target, roots: true, after: cursor, limit: 128 })
    for (const execution of page.items) if (execution.requestId?.startsWith('startup:')) initial = execution.id
    if (!page.more) break
    cursor = page.cursor
  }
  const existing = initial === undefined ? undefined : machine.inspect(machine.queries.latest(initial))
  const resumable = existing && machine.canResume(existing.id)
  // Continuing conversations retain their terminal tip until the next user
  // message requests fresh work. Opening an app never renews a work budget.
  if (existing && resumable) return existing.id
  if (existing && !existing.outcome && existing.limits.deadline > now) return existing.id
  const { timeout, ...limits } = assembly.limits
  return await machine.start(assembly.entry.target, undefined, assembly.entry.permissions,
    { ...limits, deadline: now + timeout }, `startup:${machine.revision}`)
}

// Check before the first reconciliation pass. Refusal must leave history intact.
export function checkAssembly(machine: Machine, assembly: Assembly): void {
  const targets = new Map(machine.targets.map(target => [target.id, address(target)]))
  for (const binding of assembly.bindings) {
    if (targets.get(binding.id) !== address(targetOf(binding))) throw new Error(`Assembly binding is unavailable or changed: ${binding.id}`)
  }
  const granted = new Set(assembly.permissions)
  const check = (target: Target) => {
    if (targets.get(target.id) !== address(target)) throw new Error(`Active binding is unavailable or changed: ${target.id}`)
  }
  for (const execution of activeExecutions(machine)) {
    const root = machine.inspect(execution.rootId)
    // Control terminates these trees before dispatch, preserving old outcomes
    // and unresolved attempts. An absent installation must not block its peers.
    if (machine.installations.some(item => !item.available && item.installation.bindings.some(target =>
      target.id === root.target.id && address(target) === address(root.target)))) continue
    check(execution.target)
    const installed = machine.installations.find(item => item.installation.bindings.some(target =>
      target.id === execution.target.id && address(target) === address(execution.target)))?.installation
    const permitted = installed ? new Set(installed.bindings.map(target => target.id)) : granted
    for (const id of execution.permissions) {
      if (!targets.has(id) || !permitted.has(id)) throw new Error(`Active execution permission is no longer granted: ${id}`)
    }
    for (const call of execution.calls) if (!call.outcome && call.target) check(call.target)
  }
}

function* activeExecutions(machine: Machine) {
  let cursor = 0
  for (;;) {
    const page = machine.queries.list({ active: true, after: cursor, limit: 128 })
    yield* page.items
    if (!page.more) return
    cursor = page.cursor
  }
}
