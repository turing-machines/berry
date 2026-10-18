import { developmentAccess } from './development.ts'
import { isObject, mergeConfiguration } from '../utils/object.ts'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseYaml } from '../utils/yaml.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, isReference, type Reference } from '../machine/memory/memory.ts'
import { bundleRoot, exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { targetOf, type Binding } from '../machine/control/step.ts'
import { Bindings, UnavailableBinding, UnavailableResource } from '../machine/control/bindings.ts'
import {MachinePermissions, admits, authorized, joinOptional} from '../machine/permissions.ts'
import {followSet} from '../machine/follow.ts'
import type { Target } from '../machine/control/call.ts'
import { validateInput, validateValue } from '../machine/control/tool-definition.ts'
import type { Machine } from '../machine/machine.ts'
import {declaredInstallations, declaredInstallationsWrite, startupExecution, type Configuration as AgentConfiguration, type Distribution} from '../machine/agents.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {ModelOperationResource} from '../machine/models/resource.ts'
import { compositionLoader } from './native.ts'
import {exportGrant, type CompositionLoader} from '../machine/installations.ts'
import type { CodeRuntime } from '../machine/code.ts'
import { buildFile } from './build.ts'
import { models, describeModels, type ModelKeys } from './models.ts'
import {defaultModelConnections} from './model-defaults.ts'
import {restoreMachine} from './compose.ts'
import { Development, developmentNames, type BuildFiles } from './development.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import type { Store } from '../machine/history/store.ts'
import type {ConfiguredExecutions} from './communication.ts'
import {Usage} from '../machine/usage.ts'
import type {MachineComponents} from './component-bindings.ts'
import {packageContent, readPackageMetadata} from '../machine/package.ts'
import {distribution} from './distribution.ts'
import {readMachineConfig, readPackageRequests, readModelPreference, validateMachineConfiguration, type MachineConfig, type PackageRequest, type HostConfiguration} from './machine-config.ts'
import {readModelInventory, type ModelProvider} from '../machine/models/provider.ts'
import {readComponentPackage} from '../components/package.ts'
import {Logger} from '../utils/log.ts'

export type Assembly = Readonly<{
  source: AssemblyDeclaration
  catalog: ModelCatalog
  usage: Usage
  load: CompositionLoader
  bindings: readonly Binding[]
  entry: Readonly<{ target: string; permissions: readonly string[]; conversation?: true; origin?: Json }> | undefined
  startup?: true
  permissions: readonly string[]
  limits: MachineConfig['limits']
  grants: readonly string[]
  entrySelection?: Readonly<{id: string; agent?: string}>
}>

type AssemblyDefinition = Readonly<{
  implementation: 'assembly-v1'
  models?: Reference
  capabilities: readonly string[]
  packages: readonly (PackageRequest & Readonly<{id: string; content?: Reference; component?: Reference}>)[]
  entry: string | null
  startup?: true
  permissions: readonly string[]
  limits: MachineConfig['limits']
}>

export async function buildAssembly(path: string, platform: string = process.platform): Promise<Uint8Array> {
  const data = readMachineConfig(parseYaml(readFileSync(path, 'utf8'), 'Invalid machine configuration YAML'), platform)
  const requests = data.packages

  const memory = new Memory()
  const relative = (file: string) => resolve(dirname(path), file)
  const packages: AssemblyDefinition['packages'][number][] = []
  for (const {source, ...request} of requests) {
    const component = source === undefined ? distribution.component(request.package) : undefined
    if (component) {
      if (component.package.configuration) validateValue(mergeConfiguration(component.package.defaults, request.config) ?? null,
        component.package.configuration, '$.packages.' + component.package.id + '.config')
      packages.push({...request, id: component.package.id})
      continue
    }
    const published = distribution.manifest(request.package)
    const manifest = source === undefined ? published : relative(source)
    if (!manifest) {
      const at = request.package.lastIndexOf('@')
      const metadata = readPackageMetadata({name: request.package.slice(0, at), version: request.package.slice(at + 1)})
      packages.push({...request, id: metadata.name.split('/').at(-1)!})
      continue
    }
    const content = importBundle(await buildFile(manifest, data.capabilities ?? []))
    const unwrapped = packageContent(ref => content.memory.get(ref), content.root)
    const metadata = unwrapped.package
    if (!metadata || `${metadata.name}@${metadata.version}` !== request.package) throw new Error('Selected name/version does not match package.yaml: ' + request.package)
    memory.prepare(Array.from(content.memory.closure(content.root), ref => content.memory.get(ref))).publish()
    const definition = content.memory.get(unwrapped.root)
    if (isObject(definition) && ['host-module-v1', 'component-v1'].includes(String(definition.implementation))) {
      const {descriptor} = readComponentPackage(exportBundle(content.memory, content.root), distribution.profiles)
      if (descriptor.configuration) validateValue(mergeConfiguration(descriptor.defaults, request.config) ?? null,
        descriptor.configuration, '$.packages.' + descriptor.id + '.config')
      packages.push({...request, package: `${descriptor.id}@${descriptor.revision}`, id: descriptor.id.split('/').at(-1)!, component: reference(content.root)})
      continue
    }
    if (request.config !== undefined || request.dependencies !== undefined || request.trusted !== undefined || request.enabled !== undefined)
      throw new Error('Behavioral package settings are declared by its manifest; component activation fields do not apply')
    const id = metadata.name
    packages.push({...request, package: published ? request.package : content.root, id, content: reference(content.root)})
  }
  validateMachineConfiguration({...data, packages})
  const root = memory.put({ implementation: 'assembly-v1',
    ...(data.models ? {models: reference(memory.put(data.models))} : {}),
    capabilities: data.capabilities ?? [], packages, entry: data.entry,
    ...(data.startup ? { startup: true } : {}), permissions: data.permissions, limits: data.limits })
  return exportBundle(memory, root)
}

function readAssembly(bytes: Uint8Array) {
  const { memory, root } = importBundle(bytes)
  const data = readAssemblyDefinition(memory.get(root))
  const modelPolicy = data.models ? readModelPolicy(memory.get(data.models.$ref), true) : {preference: []}
  return { memory, root, data, modelPolicy }
}

// A machine's selected declaration. Distribution bytes and retained History
// values present one read-only view; package content is exported only on use.
export type AssemblyDeclaration = Pick<AssemblySource, 'root' | 'data' | 'configuration' | 'modelPolicy'>
  & Readonly<{bundle(root: string): Uint8Array | Promise<Uint8Array>}>

// Validated distribution content is independent of every machine that uses it.
// Its private bytes and read-only values may be shared for the owner's lifetime;
// journals, capabilities and model bindings are always constructed separately.
export class AssemblySource {
  readonly #bytes: Uint8Array
  readonly #content: ReturnType<typeof readAssembly>
  readonly configuration: HostConfiguration
  constructor(bytes: Uint8Array) {
    this.#bytes = new Uint8Array(bytes)
    this.#content = readAssembly(this.#bytes)
    this.configuration = immutable(configurationOf(this.#content))
    Object.freeze(this)
  }
  get root(): string {return this.#content.root}
  get byteLength(): number {return this.#bytes.byteLength}
  get data(): AssemblyDefinition {return this.#content.data}
  get modelPolicy(): NonNullable<MachineConfig['models']> {return this.configuration.models!}
  bundle(root = this.root): Uint8Array {
    return root === this.root ? new Uint8Array(this.#bytes) : exportBundle(this.#content.memory, root)
  }
}

function readAssemblyDefinition(value: Json): AssemblyDefinition {
  const data = value as AssemblyDefinition
  if (!isObject(data) || data.implementation !== 'assembly-v1'
    || Object.keys(data).some(key => !['implementation', 'models', 'capabilities', 'packages', 'entry', 'startup', 'permissions', 'limits'].includes(key))
    || !Array.isArray(data.capabilities) || !Array.isArray(data.packages)
    || data.packages.some(item => !item.id || item.content !== undefined && !isReference(item.content)
      || item.component !== undefined && !isReference(item.component) || item.content !== undefined && item.component !== undefined)
    || data.models !== undefined && !isReference(data.models)) throw new Error('Bundle root is not an assembly')
  readPackageRequests(data.packages.map(({content: _content, component: _component, ...request}) => request))
  validateMachineConfiguration(data)
  return data
}

function readModelPolicy(value: unknown, retained = false): NonNullable<MachineConfig['models']> {
  // Previously accepted assembly content stays byte-for-byte intact. Extract
  // only its selection order; active components now own every model description
  // and route each through the user's key or Cloud.
  if (retained && isObject(value) && 'models' in value) return {preference: readModelInventory(value).preference}
  if (retained && isObject(value) && 'account' in value) return readModelPreference({preference: value.preference})
  return readModelPreference(value)
}

// Host construction uses the retained declaration before activating facilities.
// These names select contributions; they do not grant execution authority.
export function assemblyConfiguration(source: Uint8Array | AssemblySource): HostConfiguration {
  return (source instanceof AssemblySource ? source : new AssemblySource(source)).configuration
}

// Retained values already crossed History's content validation boundary.
// Readers take the declaration and model policy, never serializing or importing
// the referenced applications and their implementation closures.
async function readRetainedAssembly(declaration: Json, read: (ref: string) => Promise<Json>) {
  const data = readAssemblyDefinition(declaration)
  const modelPolicy = data.models ? readModelPolicy(await read(data.models.$ref), true) : {preference: []}
  return {data, modelPolicy}
}

export async function readAssemblyConfiguration(declaration: Json, read: (ref: string) => Promise<Json>): Promise<HostConfiguration> {
  return configurationOf(await readRetainedAssembly(declaration, read))
}

async function retainedDeclaration(root: string, history: Pick<Machine, 'value' | 'export'>): Promise<AssemblyDeclaration> {
  const retained = await readRetainedAssembly(await history.value(root), ref => history.value(ref))
  const configuration = immutable(configurationOf(retained)), data = immutable(retained.data)
  return Object.freeze({root, data, configuration, modelPolicy: configuration.models!, bundle: (ref: string) => history.export(ref)})
}

// A machine's host capabilities follow the installed app three ways, as its
// permission ceiling does: a capability the app newly declares joins the
// retained selection, one the app no longer declares leaves it, and the
// person's own changes stay. The declaration last followed is kept beside the
// selection, which is retained as a person's selection is, for the next opening.
async function followCapabilities(machine: Machine, distribution: string, declared: () => readonly string[], content: AssemblyDeclaration): Promise<readonly string[]> {
  const state = machine.state!, held = await state.get('machine.configuration', 'capabilities.declared'), selected = content.data.capabilities
  const value = held.value as {distribution?: unknown; capabilities?: unknown} | undefined
  if (held.version && (!isObject(value) || typeof value.distribution !== 'string' || !Array.isArray(value.capabilities)
    || value.capabilities.some(name => typeof name !== 'string'))) throw new Error('Invalid retained distribution capabilities')
  if (held.version && value!.distribution === distribution) return selected
  const applied = held.version ? value!.capabilities as readonly string[] : selected, next = [...declared()]
  const followed = followSet(applied, selected, next)
  const changed = followed.length !== selected.length || followed.some(name => !selected.includes(name))
  const writes: {namespace: string; key: string; version: number; value: Json}[] = [{namespace: 'machine.configuration', key: 'capabilities.declared', version: held.version, value: {distribution, capabilities: next}}]
  const source = await state.get('machine.configuration', 'source')
  if (changed && source.version && isReference(source.value)) {
    const declaration = await machine.value(source.value.$ref)
    if (!isObject(declaration)) throw new Error('Invalid retained machine configuration source')
    writes.push({namespace: 'machine.configuration', key: 'source', version: source.version, value: reference(await machine.retain({...declaration, capabilities: [...followed]}))})
  }
  await state.setBatch(writes)
  return changed ? followed : selected
}

function configurationOf({data, modelPolicy}: Pick<ReturnType<typeof readAssembly>, 'data' | 'modelPolicy'>): HostConfiguration {
  return {capabilities: data.capabilities, packages: data.packages, limits: data.limits, models: modelPolicy}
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
// A restored callback accepts ownership of that Machine before activation ends.
// Its Host must close the Machine on later failure; initialization cannot reclaim
// the published owner's History behind its shutdown/finalization boundary.
export async function openAssembly(path: string | Store, source: Uint8Array | AssemblySource, installed: readonly Binding[] | MachineComponents, keys: ModelKeys, send: typeof fetch, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), files?: BuildFiles, budgetUSD?: string, log = Logger.silent(),
  restored?: (machine: Machine, configuration: AgentConfiguration & Readonly<{distribution?: Distribution}>) => void | Promise<void>) {
  // A retained machine restores its own declaration. The distribution is
  // validated only when this opening initializes from it or when the host
  // ceiling has not yet followed the permissions it declares.
  const distributed = () => source instanceof AssemblySource ? source : source = new AssemblySource(source)
  let content!: AssemblyDeclaration, data!: AssemblyDefinition, capabilities: readonly string[] = []
  const lifecycle = log.scope('assembly')
  const snapshot = new Map(environment)
  const managed = 'bind' in installed && installed.managed === true
  let assembly!: Assembly
  const bind = async (machine: Machine, expose: boolean, handoff: () => void,
    staged?: (bindings: readonly Binding[], load: CompositionLoader) => void) => {
    const started = lifecycle.time(), held = new Set<string>()
    if (managed) {
      // Refuse a revoked host execution before component setup or credential
      // imports append State. Installed applications retain their own grants.
      const saved = await new MachinePermissions(machine.state!).read()
      const granted = new Set(saved.version ? saved.permissions : data.permissions)
      for (const execution of activeExecutions(machine)) {
        const root = machine.inspect(execution.rootId)
        if (!machine.installations.some(item => item.installation.bindings.some(target => target.id === root.target.id && address(target) === address(root.target)))) {
          checkPermissions(execution.permissions, granted)
          for (const id of execution.permissions) held.add(id)
        }
      }
      // Pin the initialization source once. Later distributions may advertise
      // other defaults, but cannot add packages or replace pending application
      // content in an existing machine. Current selections remain domain-owned.
      const source = await machine.state!.get('machine.configuration', 'source')
      if (source.version) {
        // The concurrency reader already selected and validated this source.
        // Components and Control must consume that same captured declaration.
        if (!isReference(source.value) || source.value.$ref !== content.root)
          throw new Error('Machine configuration source changed during opening')
      } else {
        const root = await machine.admit(await content.bundle(content.root))
        await machine.state!.set('machine.configuration', 'source', 0, reference(root))
      }
    } else await machine.admit(await content.bundle(content.root))
    // The host ceiling and capabilities follow the installed app, as its bundled agents do.
    const app = source instanceof AssemblySource ? source.root : bundleRoot(source)
    if (managed) await new MachinePermissions(machine.state!).follow(app, () => distributed().data.permissions, data.permissions, [...held])
    capabilities = managed ? await followCapabilities(machine, app, () => distributed().data.capabilities, content) : data.capabilities
    if ('bind' in installed) installed.validate?.(data.capabilities,
      data.entry === null || applicationEntry(data) ? undefined : data.entry)
    // Only host Steps need a configured entry. Prepared applications are
    // discovered through selections by the ordinary communication owner.
    const configured: ConfiguredExecutions = {version: address({entry: data.entry, permissions: data.permissions}),
      entries: () => assembly?.entrySelection === undefined && assembly?.entry ? [{name: data.entry!, ...assembly.entry}] : []}
    const resourcesStarted = lifecycle.time()
    const usage = new Usage(machine.state!, machine.revision, budgetUSD, log.with({machineId: machine.id}))
    const saved = managed ? await new MachinePermissions(machine.state!).read() : undefined
    let ceiling = saved?.version ? saved.permissions : data.permissions
    const catalog = new ModelCatalog([], [], usage, 'bind' in installed ? async (request, signal) => {
      const owner = installed.audioAttachments?.(machine)
      if (!owner) throw new UnavailableResource('The selected audio attachment owner is not available')
      return owner(request, signal)
    } : undefined)
    const providers = new Set<ModelProvider>(), suppliedResources = new Set<ModelOperationResource>()
    let bound: Assembly | undefined, preparing = true, changed = Promise.withResolvers<void>()
    let development: Development | undefined
    // Captured Development Targets are restored before a preparation that
    // names them binds; otherwise it would bind the current Development Tools.
    // A preparation granted them waits too: the Tools supplied at its load are
    // what its granted routines may use, so they must not depend on timing.
    const retained = Promise.withResolvers<void>()
    const settled = async (promise: Promise<unknown>, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      const cancelled = Promise.withResolvers<never>(), abort = () => cancelled.reject(signal!.reason)
      signal?.addEventListener('abort', abort, {once: true})
      try {await Promise.race([promise, cancelled.promise]); signal?.throwIfAborted()}
      finally {signal?.removeEventListener('abort', abort)}
    }
    const loading: CompositionLoader = async (...args) => {
      if (args[4]?.some(target => developmentNames.includes(target.id)) || args[2].some(id => developmentNames.includes(id)))
        await settled(retained.promise, args[7])
      for (;;) {
        args[7]?.throwIfAborted()
        const next = changed.promise, current = bound
        if (!current) throw new Error('Assembly resources have not been published')
        try {
          // A restored routine may use granted catalog Tools dynamically,
          // without pinning them as authored dependencies. Do not capture an
          // empty vocabulary while that supplier is still being published.
          if (preparing && args[4] !== undefined && args[2].some(id => !current.bindings.some(binding => binding.id === id)))
            throw new UnavailableResource('Granted composition resources are still being published')
          return await current.load(args[0], args[1], args[2], args[4] === undefined ? args[3] : current.bindings,
            args[4], args[5], args[6], args[7])
        } catch (error) {
          if (!preparing || args[4] === undefined || !(error instanceof UnavailableResource || error instanceof UnavailableBinding)) throw error
          await settled(next, args[7])
        }
      }
    }
    loading.describe = (read, root) => bound?.load.describe?.(read, root) ?? {}
    loading.inspect = (...args) => {
      if (!bound?.load.inspect) throw new Error('Composition inspection is unavailable')
      return bound.load.inspect(...args)
    }
    const update = (items: readonly Binding[]) => {
      const active = 'bind' in installed ? installed.activeProviders?.(machine) ?? [] : []
      const added = active.filter(provider => !providers.has(provider))
      const resources = ('bind' in installed ? installed.admittedModels?.(machine) ?? [] : []).filter(resource => !suppliedResources.has(resource))
      const additions = models(added, keys, send, undefined, undefined, [], resources).resources()
      const ids = new Set([...catalog.resources(), ...additions].map(resource => resource.id))
      const preference = [...new Set([...content.modelPolicy.preference, ...defaultModelConnections, ...describeModels(active).preference])].filter(id => ids.has(id))
      const metered = items.map(binding => usage.bindTool(binding))
      new Bindings([...metered, ...catalog.bindings])
      catalog.supply(additions, preference)
      for (const provider of added) providers.add(provider)
      for (const resource of resources) suppliedResources.add(resource)
      const environment = new Map([...snapshot, ...('bind' in installed ? installed.environment?.(machine) ?? [] : [])])
      bound = bindAssembly(content, [...metered, ...development?.bindings ?? []], usage, catalog, runtime, environment,
        'bind' in installed ? installed.unavailable?.(machine) ?? [] : [], managed, ceiling,
        (resources, expected) => {
          const restored = 'bind' in installed ? installed.bindingsFor?.(machine, resources, expected) ?? resources : resources
          const metered = restored.map(binding => usage.bindTool(binding))
          return development ? development.resources(metered, expected) : metered
        }, 'bind' in installed ? async () => authorized(await installed.permissions?.(machine) ?? ceiling, machine.targets) : undefined, managed && preparing)
      assembly = Object.freeze({...bound, load: loading})
      if (staged && managed) {
        machine.supply(assembly.bindings)
        staged(assembly.bindings, loading)
      }
      changed.resolve(); changed = Promise.withResolvers<void>()
    }
    // The installed app's own package for each agent it ships. An agent the
    // machine's declaration installed is a system part and takes the package
    // the app's own declaration carries; one installed later from a package
    // the app publishes is a user part and takes that package, built as the
    // declaration is: against the capabilities the app declares, never against
    // the Tools this machine happens to supply now. Renewal builds it off the
    // opening path, and a package that cannot be built keeps its reason.
    const shipped = (machine: Machine): Distribution => async id => {
      if (content.data.packages.some(item => item.id === id)) {
        const app = distributed(), declared = app.data.packages.find(item => item.id === id)?.content
        return declared && {type: 'system', bytes: app.bundle(declared.$ref), grants: assembly.grants}
      }
      const preparation = machine.selections.find(item => item.id === id)?.preparation
      const name = machine.installations.find(item => item.root === preparation)?.package?.name
      const manifest = name === undefined ? undefined : distribution.named(name)
      if (!manifest) return undefined
      const building = lifecycle.time()
      try {
        const bytes = await buildFile(manifest, distributed().data.capabilities)
        lifecycle.emit('info', 'assembly.distribution', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(building)})
        return {type: 'user', bytes, grants: assembly.grants}
      } catch (error) {
        lifecycle.emit('warn', 'assembly.distribution', {machineId: machine.id, outcome: 'failed', durationMs: lifecycle.elapsed(building),
          errorType: error instanceof Error ? error.name : 'Error'})
        throw error
      }
    }
    let published = false
    const publish = async () => {
      if (published) return
      published = true
      const selection = applicationEntry(data)
      if (expose && restored) {
        await restored(machine, {limits: data.limits, ...(data.startup ? {startup: true} : {}),
          ...(selection ? {entrySelection: selection} : data.entry ? {entry: {target: data.entry, permissions: data.permissions}} : {}),
          ...(managed ? {distribution: shipped(machine)} : {})})
        handoff()
      }
      lifecycle.emit('info', 'assembly.readable', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(started)})
    }
    let suppliedBindings: readonly Binding[]
    try {
      try {
        suppliedBindings = 'bind' in installed ? await installed.bind(machine, data.permissions, configured, {...configurationOf(content), capabilities}, publish,
          managed ? update : undefined, managed ? {distribution: app, packages: () => distributed().data.packages} : undefined) : installed
      } finally {preparing = false; changed.resolve()}
      await publish()
      lifecycle.emit('info', 'assembly.resources', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(resourcesStarted), count: suppliedBindings.length})
      ceiling = 'bind' in installed ? await installed.permissions?.(machine) ?? data.permissions : data.permissions
      if ('bind' in installed) installed.observeModels?.(machine, catalog)
      const permissions = ceiling.filter(id => !developmentNames.includes(id))
      development = data.capabilities.some(id => developmentNames.includes(id))
        ? new Development(developmentAccess(machine), permissions, data.limits, new SystemClock(), permissions, files) : undefined
      const retainedStarted = lifecycle.time()
      if (development) await development.retain(machine)
      lifecycle.emit('info', 'assembly.retained', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(retainedStarted), count: machine.installations.length})
    } finally {retained.resolve()}
    update(suppliedBindings)
    lifecycle.emit('info', 'assembly.bound', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(started)})
    return assembly.bindings
  }
  const load: CompositionLoader = (...args) => assembly.load(...args)
  load.describe = (read, root) => assembly.load.describe?.(read, root) ?? {}
  load.inspect = (...args) => {
    if (!assembly.load.inspect) throw new Error('Composition inspection is unavailable')
    return assembly.load.inspect(...args)
  }
  const options = {log}
  // Factories only assemble bindings. Validate their actual contracts using an
  // in-memory Machine before opening user storage; then bind the real owner.
  const release = (machine: Machine) => 'bind' in installed ? installed.release?.(machine) : undefined
  let handedOff = false
  const open = async (storage: string | Store, expose = false) => {
    let owner: Machine | undefined
    try {
      const restored = await restoreMachine(storage, async (history, state) => {
        const started = lifecycle.time()
        // Select the retained declaration before constructing Control. Loading it
        // only in bind would already have admitted a newer distribution's capacity.
        const retained = managed ? await state.get('machine.configuration', 'source') : undefined
        if (retained?.version && !isReference(retained.value)) throw new Error('Invalid retained machine configuration source')
        // History already owns the retained closure. Read its declaration
        // directly; never export and re-import the whole selected source.
        content = retained?.version ? await retainedDeclaration((retained.value as Reference).$ref, history) : distributed()
        data = content.data
        lifecycle.emit('info', 'assembly.source', {machineId: history.machineId, outcome: 'completed', durationMs: lifecycle.elapsed(started)})
        return data.limits.concurrency
      }, options)
      owner = restored.machine
      const acquisition = Promise.withResolvers<void>()
      void acquisition.promise.catch(() => {})
      let preparation: Promise<void> | undefined
      try {
        const supplied = await bind(owner, expose, () => {handedOff = true}, managed ? (bindings, loader) => {
          if (!preparation) {
            preparation = restored.bind(bindings, loader, acquisition.promise)
            void preparation.catch(() => {})
          }
        } : undefined)
        acquisition.resolve()
        await (preparation ?? restored.bind(supplied, load))
      } catch (error) {
        acquisition.reject(error)
        await preparation?.catch(() => {})
        throw error
      }
      return owner
    }
    catch (error) {
      const failed = owner
      if (failed && !handedOff) try {await failed.close(undefined, async () => {await release(failed)})}
      catch (cleanup) {throw new AggregateError([error, cleanup], 'Assembly binding and cleanup failed')}
      throw error
    }
  }
  if (!managed) {
    const candidate = await open(new MemoryStore())
    try {await release(candidate)} finally {await candidate.close()}
  } else if ('bind' in installed && typeof path === 'string' && !existsSync(path)) {
    // A new machine can only initialize from the distributed declaration:
    // refuse an unavailable host capability before creating its storage.
    const {data: initial} = distributed()
    installed.validate?.(initial.capabilities, initial.entry === null || applicationEntry(initial) ? undefined : initial.entry)
  }
  const machine = await open(path, true)
  try {
    const started = lifecycle.time()
    assembly = await initializeAssembly(machine, assembly, content, managed)
    lifecycle.emit('info', 'assembly.initialized', {machineId: machine.id, outcome: 'completed', durationMs: lifecycle.elapsed(started), count: machine.selections.length})
    return { machine, assembly }
  } catch (error) {
    if (!handedOff) try {await machine.close(undefined, async () => {await release(machine)})}
    catch (cleanup) {throw new AggregateError([error, cleanup], 'Assembly initialization and cleanup failed')}
    throw error
  }
}

function bindAssembly(source: AssemblyDeclaration, installed: readonly Binding[],
  usage: Usage,
  catalog: ModelCatalog, runtime?: CodeRuntime,
  environment: ReadonlyMap<string, string> = new Map(), unavailable: readonly string[] = [], managed = false, ceiling: readonly string[] = source.data.permissions,
  bindingsFor: (bindings: readonly Binding[], expected: readonly Target[]) => readonly Binding[] = bindings => bindings,
  currentCeiling?: () => Promise<readonly string[]>, preparing = false): Assembly {
  const {data} = source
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
  // New preparation runs inside History's transaction. Read current authority
  // there rather than capturing the host-opening policy for its whole lifetime.
  // An inspection is only a proposal; acceptance independently reads it again.
  const scoped = async () => currentCeiling
    ? compositionLoader(catalog, await currentCeiling(), runtime, environment) : native
  const load: CompositionLoader = async (read, root, permissions, resources, expected, captures, connections, signal) =>
    (await scoped())(read, root, permissions, bindingsFor(resources, expected ?? []), expected, captures, connections, signal)
  load.describe = native.describe
  load.inspect = async (...args) => (await scoped()).inspect(...args)
  const configured = new Bindings([...code, ...catalog.bindings])
  if (!managed && ceiling.some(id => !configured.has(id) && !unavailable.includes(id))) throw new Error('Assembly permission names an unavailable binding')
  const selected = applicationEntry(data)
  const entry = data.entry === null || selected ? undefined : configured.get(data.entry)?.target
  if (data.entry !== null && !selected && entry?.kind !== 'step' && !(preparing && entry === undefined))
    throw new Error('Assembly entry must name an installation or configured step')
  if (data.startup && entry) validateInput(entry.definition, undefined)
  return Object.freeze({ source, catalog, usage,
    load, grants, bindings: Object.freeze(configured.implementations),
    ...(selected ? {entrySelection: selected} : {}),
    entry: entry === undefined ? undefined : immutable({target: entry.id, permissions: ceiling}),
    permissions: ceiling, limits: data.limits, ...(data.startup ? { startup: true as const } : {}) })
}

async function initializeAssembly(machine: Machine, assembly: Assembly, source: AssemblyDeclaration, managed = false): Promise<Assembly> {
  const {data} = source
  for (const item of data.packages) {
    // A selection (including a removal tombstone) is user-owned. Defaults only
    // initialize absent selections; opening a host never overwrites that choice.
    if (!item.content || machine.selections.some(selection => selection.id === item.id)) continue
    const bundle = await source.bundle(item.content.$ref)
    // What the app applied is recorded with the selection, so a package the
    // person later chooses instead stays theirs when the app updates.
    const declared = await declaredInstallations(machine.state!)
    const admission = {conditions: [], related: [declaredInstallationsWrite(declared.version, {...declared.installations, [item.id]: item.content.$ref})]}
    try {
      const root = await machine.prepare(bundle, assembly.grants)
      await machine.selectInstallation(item.id, 0, root, undefined, undefined, admission)
    } catch (error) {
      // A missing optional resource must not hide machine administration.
      // Retain explicit selection intent at the same owner as other bundles.
      // Existing selections, including removal tombstones, stay exact.
      if (!managed || !(error instanceof UnavailableResource)) throw error
      const root = await machine.admit(bundle)
      await machine.selectInstallation(item.id, 0, root, assembly.grants, undefined, admission)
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
    : prepared?.available && callable ? {...callable, permissions: exportGrant(prepared, callable, machine.targets),
      origin: {preparation: reference(prepared.root), agent: name!, selection: selected!.id}} : undefined
  if (prepared?.available && !entry) throw new Error('Assembly entry installation has no launcher')
  if (assembly.startup && entry) validateInput(machine.targets.find(target => target.id === entry.target)!.definition, undefined)
  return Object.freeze({...assembly, entry})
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
          || execution.requestId?.startsWith('session:') || execution.previousExecutionId)
        && address(execution.target) !== address(targetOf(entry))) await machine.cancel(execution.id)
    }
  }
  checkAssembly(machine, assembly)
  if (!assembly.startup) return undefined
  const selection = assembly.entrySelection
  const current = startupExecution(machine, assembly)
  const existing = current === undefined ? undefined : machine.inspect(current)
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
    if (!machine.hasTarget(targetOf(binding))) throw Object.assign(new Error(`Assembly binding is unavailable or changed: ${binding.id}`), {code: 'BERRY_BINDING_UNAVAILABLE'})
  }
  const granted = new Set(assembly.permissions)
  const check = (target: Target) => {
    if (!machine.hasTarget(target)) throw Object.assign(new Error(`Active binding is unavailable or changed: ${target.id}`), {code: 'BERRY_BINDING_UNAVAILABLE'})
  }
  for (const execution of activeExecutions(machine)) {
    const root = machine.inspect(execution.rootId)
    // Control terminates these trees before dispatch, preserving old outcomes
    // and unresolved attempts. An absent installation must not block its peers.
    if (machine.installations.some(item => !item.available && item.installation.bindings.some(target =>
      target.id === root.target.id && address(target) === address(root.target)))) continue
    check(execution.target)
    const prepared = machine.installations.find(item => item.installation.bindings.some(target =>
      target.id === execution.target.id && address(target) === address(execution.target))), installed = prepared?.installation
    // Captured dependencies pin implementations; accepted dynamic grants do not.
    // A missing optional Tool refuses its call without blocking unrelated work.
    const permitted = installed ? new Set([...installed.permissions, ...installed.bindings.map(target => target.id)]) : granted
    checkPermissions(execution.permissions, permitted, installed ? undefined : targets,
      prepared && (id => admits(prepared.optional && joinOptional(Object.values(prepared.optional)), prepared.installation.permissions, id)))
    // A Tool call recorded against an earlier version of a still supplied Tool,
    // such as a model connection whose description changed, is refused by
    // Control before dispatch; it must not keep the installed agent from opening.
    for (const call of execution.calls) if (!call.outcome && call.target && !(installed && call.target.kind === 'tool'
      && address(machine.targets.find(target => target.id === call.target!.id)?.definition ?? null) === address(call.target.definition))) check(call.target)
  }
}

function checkPermissions(permissions: readonly string[], permitted: ReadonlySet<string>, targets?: ReadonlyMap<string, string>, optional?: (id: string) => boolean): void {
  for (const id of permissions) if (!permitted.has(id) && !optional?.(id) || targets && !targets.has(id))
    throw Object.assign(new Error(`Active execution permission is no longer granted: ${id}`), {code: 'BERRY_PERMISSION_REVOKED'})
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
