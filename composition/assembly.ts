import { developmentAccess } from './development.ts'
import { hasKeys, isObject, mergeConfiguration } from '../utils/object.ts'
import { readFileSync } from 'node:fs'
import { dirname, resolve, isAbsolute } from 'node:path'
import { parseYaml } from '../utils/yaml.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import { Bindings, UnavailableResource } from '../machine/control/bindings.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type { Target } from '../machine/control/call.ts'
import { validateInput, validateValue } from '../machine/control/tool-definition.ts'
import { validateLimits, type Limits } from '../machine/control/limits.ts'
import type { Machine } from '../machine/machine.ts'
import type { ModelCatalog } from '../machine/models/catalog.ts'
import { compositionLoader, historicalAgents } from './native.ts'
import { readAgentManifestMigration, type CompositionLoader } from '../machine/installations.ts'
import type { CodeRuntime } from '../machine/code.ts'
import { buildFile } from './build.ts'
import { models, type ModelKeys } from './models.ts'
import { compose } from './compose.ts'
import { Development, developmentNames, type BuildFiles } from './development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Store } from '../machine/history/store.ts'
import type {ConfiguredExecutions} from './communication.ts'
import {Usage} from '../machine/usage.ts'
import type {MachineComponents} from './component-bindings.ts'
import {readModelInventory} from '../machine/models/provider.ts'
import {packageContent, readPackage, readPackageMetadata} from '../machine/package.ts'
import {distribution, readPackageRequests, type PackageRequest, type HostConfiguration} from './distribution.ts'

type Declaration = Readonly<{
  models?: Readonly<{preference: readonly string[]}>
  capabilities?: readonly string[]
  packages?: readonly PackageRequest[]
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
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true; origin?: Json }> | undefined
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
  installations: readonly Readonly<{id: string; bundle: Uint8Array}>[]
  grants: readonly string[]
  entrySelection?: Readonly<{id: string; agent?: string}>
}>

type AssemblyDefinition = Readonly<{
  implementation: 'assembly-v1'
  models?: Reference
  capabilities: readonly string[]
  packages: readonly (PackageRequest & Readonly<{id: string; content?: Reference}>)[]
  entry: string | null
  startup?: true
  permissions: readonly string[]
  limits: Declaration['limits']
}>

const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
  && value.every(item => typeof item === 'string' && item.trim()) && new Set(value).size === value.length

function validateConfiguration(data: Pick<Declaration, 'entry' | 'startup' | 'permissions' | 'limits' | 'capabilities'> & {
  packages?: readonly Readonly<{id?: string; content?: Reference}>[]
}): void {
  if (data.entry !== null && (typeof data.entry !== 'string' || !data.entry.trim()) || !strings(data.permissions)
    || data.startup !== undefined && data.startup !== true
    || data.startup && data.entry === null
    || !data.limits || !hasKeys(data.limits, ['calls', 'concurrency', 'steps', 'timeout'])) throw new Error('Invalid assembly declaration')
  const { timeout, ...limits } = data.limits
  validateLimits({ ...limits, deadline: timeout }, 0)
  for (const {id, content} of data.packages ?? []) if (content && id && data.capabilities?.includes(id))
    throw new Error('Assembly installation and component names collide: ' + id)
  const ids = data.packages?.flatMap(item => item.id ? [item.id] : []) ?? []
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate machine package instance')
}

export async function buildAssembly(path: string, platform: string = process.platform): Promise<Uint8Array> {
  const data = immutable(parseYaml(readFileSync(path, 'utf8'), 'Invalid assembly YAML')) as Declaration
  if (!isObject(data)
    || Object.keys(data).some(key => !['models', 'capabilities', 'packages', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || data.capabilities !== undefined && !strings(data.capabilities)) throw new Error('Invalid assembly declaration')
  const requests = readPackageRequests(data.packages ?? [], platform)
  validateConfiguration({...data, packages: requests})
  if (data.models !== undefined) readModelPolicy(data.models)

  const memory = new Memory()
  const relative = (file: string) => resolve(dirname(path), file)
  const packages: AssemblyDefinition['packages'][number][] = []
  for (const request of requests) {
    const component = distribution.component(request.package)
    if (component) {
      if (component.package.configuration) validateValue(mergeConfiguration(component.package.defaults, request.config) ?? null,
        component.package.configuration, '$.packages.' + (request.id ?? component.package.id) + '.config')
      packages.push({...request, id: request.id ?? component.package.id})
      continue
    }
    const published = distribution.manifest(request.package)
    const manifest = published ?? (request.package.startsWith('.') || isAbsolute(request.package) ? relative(request.package) : undefined)
    if (!manifest) {
      const at = request.package.lastIndexOf('@')
      const metadata = readPackageMetadata({name: request.package.slice(0, at), version: request.package.slice(at + 1)})
      packages.push({...request, id: request.id ?? metadata.name})
      continue
    }
    if (request.config !== undefined || request.dependencies !== undefined || request.trusted !== undefined || request.enabled !== undefined)
      throw new Error('Behavioral package settings are declared by its manifest; component activation fields do not apply')
    const content = importBundle(await buildFile(manifest, data.capabilities ?? []))
    if (published) {
      const metadata = packageContent(ref => content.memory.get(ref), content.root).package
      if (!metadata || `${metadata.name}@${metadata.version}` !== request.package) throw new Error('Distribution release does not match the package manifest: ' + request.package)
    }
    memory.prepare(Array.from(content.memory.closure(content.root), ref => content.memory.get(ref))).publish()
    const id = request.id ?? (published ? request.package.slice(0, request.package.lastIndexOf('@')).split('/').at(-1) : undefined)
    if (!id) throw new Error('A local manifest package requires an explicit instance id')
    packages.push({...request, package: published ? request.package : content.root, id, content: reference(content.root)})
  }
  validateConfiguration({...data, packages})
  const root = memory.put({ implementation: 'assembly-v1',
    ...(data.models ? {models: reference(memory.put(data.models))} : {}),
    capabilities: data.capabilities ?? [], packages, entry: data.entry,
    ...(data.startup ? { startup: true } : {}), permissions: data.permissions, limits: data.limits })
  return exportBundle(memory, root)
}

function readAssembly(bytes: Uint8Array) {
  const { memory, root } = importBundle(bytes)
  const data = memory.get(root) as AssemblyDefinition
  if (!isObject(data) || data.implementation !== 'assembly-v1'
    || Object.keys(data).some(key => !['implementation', 'models', 'capabilities', 'packages', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || !strings(data.capabilities) || !Array.isArray(data.packages)
    || data.packages.some(item => !item.id || item.content !== undefined && !isReference(item.content))
    || data.models !== undefined && !isReference(data.models)) throw new Error('Bundle root is not an assembly')
  readPackageRequests(data.packages.map(({content: _content, ...request}) => request))
  validateConfiguration(data)
  const modelPolicy = data.models ? readModelPolicy(memory.get(data.models.$ref), true) : {preference: []}
  return { memory, data, modelPolicy }
}

function readModelPolicy(value: unknown, retained = false): NonNullable<Declaration['models']> {
  // Previously accepted assembly content stays byte-for-byte intact. Extract
  // only its selection order; active components now own every model description.
  if (retained && isObject(value) && 'models' in value) return {preference: readModelInventory(value).preference}
  if (!isObject(value) || !hasKeys(value, ['preference']) || !strings(value.preference)) throw new Error('Invalid assembly model preference')
  return immutable(value) as NonNullable<Declaration['models']>
}

// Host construction uses the retained declaration before activating facilities.
// These names select contributions; they do not grant execution authority.
export function assemblyConfiguration(bytes: Uint8Array): HostConfiguration {
  const {data} = readAssembly(bytes)
  return {capabilities: data.capabilities, packages: data.packages, limits: data.limits}
}

function applicationEntry(data: AssemblyDefinition): Assembly['entrySelection'] {
  if (data.entry === null) return
  const [id, agent, extra] = data.entry.split('#')
  if (!data.packages.some(item => item.content && item.id === id)) return
  if (extra !== undefined || agent === '') throw new Error('Assembly agent entry must be installation#agent, or a single-agent installation')
  return {id: id!, ...(agent === undefined ? {} : {agent})}
}

// Machine-bound capabilities receive the actual owner before native binding or
// installation recovery. No placeholder Tool can enter an accepted composition.
export async function openAssembly(path: string | Store, bytes: Uint8Array, installed: readonly Binding[] | MachineComponents, keys: ModelKeys, send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), files?: BuildFiles, budgetUSD?: string) {
  let content = readAssembly(bytes), { data } = content
  const snapshot = new Map(environment)
  const managed = 'bind' in installed && installed.managed === true
  if ('bind' in installed) installed.validate?.(data.capabilities,
    data.entry === null || applicationEntry(data) ? undefined : data.entry)
  let assembly!: Assembly
  const bind = async (machine: Machine) => {
    if (managed) {
      // Refuse a revoked host execution before component migrations or setup
      // imports append State. Installed applications retain their own grants.
      const saved = await new MachinePermissions(machine.state!).read()
      const granted = new Set(saved.version ? saved.permissions : data.permissions)
      for (const execution of activeExecutions(machine)) {
        const root = machine.inspect(execution.rootId)
        if (!machine.installations.some(item => item.installation.bindings.some(target => target.id === root.target.id && address(target) === address(root.target))))
          checkPermissions(execution.permissions, granted)
      }
      // Pin the initialization source once. Later distributions may advertise
      // other defaults, but cannot add packages or replace pending application
      // content in an existing machine. Current selections remain domain-owned.
      const source = await machine.state!.get('machine.configuration', 'source')
      if (source.version) {
        if (!isReference(source.value)) throw new Error('Invalid retained machine configuration source')
        bytes = await machine.export(source.value.$ref)
        content = readAssembly(bytes)
        data = content.data
        // Selection migration may finish through a different host opening.
        // Only its exact pending source, or a source retained before the first
        // migration record, is eligible for the bounded authoring upgrade.
        const migrationRecord = await machine.state!.get('machine.migrations', 'agent-manifests')
        const migration = readAgentManifestMigration(migrationRecord.value)
        const pendingSource = migrationRecord.version ? migration.pendingSource : source.value
        if (pendingSource !== undefined) {
          if (pendingSource.$ref !== source.value.$ref) throw new Error('Pending agent manifest migration does not match the retained configuration source')
          const {memory} = content, read = (ref: string) => memory.get(ref)
          const unnamed = new Set(migration.unnamed.map(item => item.$ref))
          let changed = false
          const packages = data.packages.map(item => {
            if (!item.content) return item
            const captured = packageContent(read, item.content.$ref)
            if (captured.package?.agents) return item
            const agents = historicalAgents(read, captured.root)
            if (!agents) return item
            const packaged = readPackage({...captured.package,
              name: captured.package?.name ?? `local/agent-${address(item.id).slice(7, 23)}`,
              version: captured.package?.version ?? '1', implementation: 'package-v1', content: reference(captured.root), agents})
            const root = memory.put(packaged)
            if (!captured.package) unnamed.add(root)
            changed = true
            return {...item, ...(item.package === item.content.$ref ? {package: root} : {}), content: reference(root)}
          })
          const root = changed ? memory.put({...data, packages}) : source.value.$ref
          if (changed) {
            bytes = exportBundle(memory, root)
            await machine.admit(bytes)
            content = readAssembly(bytes)
            data = content.data
          }
          await machine.state!.setBatch([
            ...(changed ? [{namespace: 'machine.configuration', key: 'source', version: source.version, value: reference(root)}] : []),
            {namespace: 'machine.migrations', key: 'agent-manifests', version: migrationRecord.version,
              value: {completed: migration.completed, unnamed: [...unnamed].sort().map(reference)}},
          ], undefined, [{namespace: 'machine.configuration', key: 'source', version: source.version}])
        }
      } else {
        const migrationRecord = await machine.state!.get('machine.migrations', 'agent-manifests')
        const migration = readAgentManifestMigration(migrationRecord.value)
        if (migration.pendingSource !== undefined) throw new Error('Pending agent manifest migration requires its retained configuration source')
        const root = await machine.admit(bytes)
        // Mark fresh source as observed in the same State transition. A failed
        // first preparation cannot turn a new technical entry into an agent on
        // the next opening by making it look like pre-contract retained source.
        await machine.state!.setBatch([
          {namespace: 'machine.configuration', key: 'source', version: 0, value: reference(root)},
          {namespace: 'machine.migrations', key: 'agent-manifests', version: migrationRecord.version, value: migration},
        ])
      }
    }
    if ('bind' in installed) installed.validate?.(data.capabilities,
      data.entry === null || applicationEntry(data) ? undefined : data.entry)
    // Only host Steps need a configured entry. Prepared applications are
    // discovered through selections by the ordinary communication owner.
    const configured: ConfiguredExecutions = {version: address({entry: data.entry, permissions: data.permissions}),
      entries: () => assembly?.entrySelection === undefined && assembly?.entry ? [{name: data.entry!, ...assembly.entry}] : []}
    const supplied = 'bind' in installed ? await installed.bind(machine, data.permissions, configured, assemblyConfiguration(bytes)) : installed
    const ceiling = 'bind' in installed ? installed.permissions?.(machine) ?? data.permissions : data.permissions
    const unavailable = 'bind' in installed ? installed.unavailable?.(machine) ?? [] : []
    const activeProviders = 'bind' in installed ? installed.activeProviders?.(machine) ?? [] : []
    const currentEnvironment = new Map([...snapshot, ...('bind' in installed ? installed.environment?.(machine) ?? [] : [])])
    const usage = new Usage(machine.state!, machine.revision, budgetUSD)
    const suppliedModels = 'bind' in installed ? installed.admittedModels?.(machine) ?? [] : []
    const catalog = models(activeProviders, keys, send, undefined, usage, content.modelPolicy.preference, suppliedModels,
      'bind' in installed ? installed.audioAttachments?.(machine) : undefined)
    if ('bind' in installed) installed.observeModels?.(machine, catalog)
    const permissions = ceiling.filter(id => !developmentNames.includes(id))
    const development = data.capabilities.some(id => developmentNames.includes(id))
      ? new Development(developmentAccess(machine), permissions, data.limits, new SystemClock(), permissions, files) : undefined
    if (development) {
      // A bounded migration witness for pre-capture preparations. This candidate
      // is never selected for new work; retain() requires exact accepted Targets.
      const external = new Set([...supplied.filter(binding => 'tool' in binding).map(binding => binding.id), ...catalog.bindings.map(binding => binding.id)])
      const former = permissions.filter(id => external.has(id))
      await development.retain(machine, new Development(developmentAccess(machine), former, data.limits, new SystemClock(), former, files))
    }
    assembly = bindAssembly(bytes, content, [...supplied, ...development?.bindings ?? []], usage, catalog, runtime, currentEnvironment, unavailable, managed, ceiling,
      (resources, expected) => {
        const restored = 'bind' in installed ? installed.bindingsFor?.(machine, resources, expected) ?? resources : resources
        return development ? development.resources(restored, expected) : restored
      })
    return assembly.bindings
  }
  const load: CompositionLoader = (...args) => assembly.load(...args)
  load.describe = (read, root) => assembly.load.describe?.(read, root) ?? {}
  load.inspect = (...args) => {
    if (!assembly.load.inspect) throw new Error('Composition inspection is unavailable')
    return assembly.load.inspect(...args)
  }
  const options = {load}
  // Factories only assemble bindings. Validate their actual contracts using an
  // in-memory Machine before opening user storage; then bind the real owner.
  const release = (machine: Machine) => 'bind' in installed ? installed.release?.(machine) : undefined
  const open = async (storage: string | Store) => {
    let owner: Machine | undefined
    try {return await compose(storage, machine => {owner = machine; return bind(machine)}, async (history, state) => {
      // Select the retained declaration before constructing Control. Loading it
      // only in bind would already have admitted a newer distribution's capacity.
      if (managed) {
        const source = await state.get('machine.configuration', 'source')
        if (source.version) {
          if (!isReference(source.value)) throw new Error('Invalid retained machine configuration source')
          bytes = await history.export(source.value.$ref)
          content = readAssembly(bytes)
          data = content.data
        }
      }
      return data.limits.concurrency
    }, options)}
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
    assembly = await initializeAssembly(machine, assembly, managed)
    return { machine, assembly }
  } catch (error) {
    try {await release(machine)} catch (cleanup) {throw new AggregateError([error, cleanup], 'Assembly initialization and cleanup failed')}
    throw error
  }
}

function bindAssembly(bytes: Uint8Array, { memory, data }: ReturnType<typeof readAssembly>, installed: readonly Binding[],
  usage: Usage,
  catalog: ModelCatalog, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), unavailable: readonly string[] = [], managed = false, ceiling: readonly string[] = data.permissions,
  bindingsFor: (bindings: readonly Binding[], expected: readonly Target[]) => readonly Binding[] = bindings => bindings): Assembly {

  const supplied = new Map(installed.map(binding => [binding.id, binding]))
  if (supplied.size !== installed.length) throw new Error('Duplicate installed component ID')
  const requested = managed ? [] : data.capabilities.flatMap(id => {
    const binding = supplied.get(id)
    if (!binding && unavailable.includes(id)) return []
    if (!binding) throw new Error(`Component is not installed: ${id}`)
    return [binding]
  })
  // Managed installations publish their current catalog independently of the
  // distribution's initial contribution list. Existing execution grants stay exact.
  const code = managed ? installed : requested
  // Content is prepared under the same scoped loader used by ordinary installs.
  // Host entry selection does not change a bundle's declared launcher or flow.
  const steps = new Set(code.filter(binding => !('tool' in binding)).map(binding => binding.id))
  const grants = ceiling.filter(id => !steps.has(id))
  const native = compositionLoader(catalog, ceiling, runtime, environment)
  const load: CompositionLoader = (read, root, permissions, resources, expected, captures, connections) => native(read, root, permissions,
    bindingsFor(resources, expected ?? []), expected, captures, connections)
  if (native.describe) load.describe = native.describe
  if (native.inspect) load.inspect = native.inspect
  const configured = new Bindings([...code, ...catalog.bindings])
  if (!managed && ceiling.some(id => !configured.has(id) && !unavailable.includes(id))) throw new Error('Assembly permission names an unavailable binding')
  const selected = applicationEntry(data)
  const entry = data.entry === null || selected ? undefined : configured.get(data.entry)?.target
  if (data.entry !== null && !selected && entry?.kind !== 'step') throw new Error('Assembly entry must name an installation or configured step')
  if (data.startup && entry) validateInput(entry.definition, undefined)
  return Object.freeze({ bundle: bytes.slice(), catalog, usage,
    load, grants, bindings: Object.freeze(configured.implementations),
    installations: data.packages.flatMap(item => item.content ? [{id: item.id, bundle: exportBundle(memory, item.content.$ref)}] : []),
    ...(selected ? {entrySelection: selected} : {}),
    entry: entry === undefined ? undefined : immutable({target: entry.id, permissions: ceiling}),
    permissions: ceiling, limits: data.limits, ...(data.startup ? { startup: true as const } : {}) })
}

async function initializeAssembly(machine: Machine, assembly: Assembly, managed = false): Promise<Assembly> {
  try {
    for (const item of assembly.installations) {
      // A selection (including a removal tombstone) is user-owned. Defaults only
      // initialize absent selections; opening a host never overwrites that choice.
      if (machine.selections.some(selection => selection.id === item.id)) continue
      try {
        const root = await machine.prepare(item.bundle, assembly.grants)
        await machine.selectInstallation(item.id, 0, root)
      } catch (error) {
        // A missing optional resource must not hide machine administration.
        // Retain explicit selection intent at the same owner as other bundles.
        // Existing selections, including removal tombstones, stay exact.
        if (!managed || !(error instanceof UnavailableResource)) throw error
        const root = await machine.admit(item.bundle)
        await machine.selectInstallation(item.id, 0, root, assembly.grants)
      }
    }
    await machine.prepareRequestedInstallations()
    const selected = assembly.entrySelection === undefined ? undefined
      : machine.selections.find(item => item.id === assembly.entrySelection!.id)
    const prepared = selected?.preparation ? machine.installations.find(item => item.root === selected.preparation) : undefined
    const names = Object.keys(prepared?.agents ?? {})
    const name = assembly.entrySelection?.agent ?? (names.length === 1 ? names[0] : undefined)
    if (prepared?.available && !name && names.length > 1) throw new Error('Assembly entry must choose installation#agent for a package with multiple agents')
    const agent = name !== undefined && prepared && Object.hasOwn(prepared.agents, name) ? prepared.agents[name] : undefined
    const callable = agent && prepared!.installation.exports.find(entry => entry.name === agent.entry)
    const entry = assembly.entrySelection === undefined ? assembly.entry
      : prepared?.available && callable ? {...callable, origin: {preparation: reference(prepared.root), agent: name!, selection: selected!.id}} : undefined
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
  if (!assembly.startup) return undefined
  const selection = assembly.entrySelection
  const origin = assembly.entry?.origin
  const name = selection?.agent ?? (isObject(origin) && typeof origin.agent === 'string' ? origin.agent : undefined)
  let initial: string | undefined, cursor = 0
  for (;;) {
    const page = machine.queries.list({ roots: true, after: cursor, limit: 128 })
    for (const execution of page.items) {
      if (!/^startup:\d+$/.test(execution.requestId ?? '')) continue
      const retained = execution.origin
      const matches = selection
        ? isObject(retained) && retained.selection === selection.id && (name === undefined || retained.agent === name)
        : assembly.entry && execution.target.id === assembly.entry.target && (retained === undefined
          || isObject(retained) && isObject(origin) && retained.agent === origin.agent && retained.selection === origin.selection)
      if (matches) initial = execution.id
    }
    if (!page.more) break
    cursor = page.cursor
  }
  const existing = initial === undefined ? undefined : machine.inspect(machine.queries.latest(initial))
  // Home belongs to the configured public agent, not its current code revision.
  // Keep the exact accepted chain even when its binding is unavailable or ended.
  // Merely reopening the machine must never replace it or renew its allowance.
  if (existing && selection) return existing.id
  if (!assembly.entry) return undefined
  const resumable = existing && machine.canResume(existing.id)
  const configuredEntry = assembly.bindings.find(binding => binding.id === assembly.entry!.target)
  // Continuing conversations retain their terminal tip until the next user
  // message requests fresh work. Opening an app never renews a work budget.
  if (existing && (resumable || existing.target.port?.input && configuredEntry && 'step' in configuredEntry && configuredEntry.resume)) return existing.id
  if (existing && !existing.outcome && existing.limits.deadline > now) return existing.id
  const { timeout, ...limits } = assembly.limits
  return await machine.start(assembly.entry.target, undefined, assembly.entry.permissions,
    { ...limits, deadline: now + timeout }, `startup:${machine.revision}`, assembly.entry.origin)
}

// Check before the first reconciliation pass. Refusal must leave history intact.
export function checkAssembly(machine: Machine, assembly: Assembly): void {
  const targets = new Map(machine.targets.map(target => [target.id, address(target)]))
  for (const binding of assembly.bindings) {
    if (!machine.hasTarget(targetOf(binding))) throw new Error(`Assembly binding is unavailable or changed: ${binding.id}`)
  }
  const granted = new Set(assembly.permissions)
  const check = (target: Target) => {
    if (!machine.hasTarget(target)) throw new Error(`Active binding is unavailable or changed: ${target.id}`)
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
    checkPermissions(execution.permissions, permitted, targets)
    for (const call of execution.calls) if (!call.outcome && call.target) check(call.target)
  }
}

function checkPermissions(permissions: readonly string[], permitted: ReadonlySet<string>, targets?: ReadonlyMap<string, string>): void {
  for (const id of permissions) if (!permitted.has(id) || targets && !targets.has(id)) throw new Error(`Active execution permission is no longer granted: ${id}`)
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
