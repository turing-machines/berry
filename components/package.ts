import type {ComponentContent, BindingContext} from './contracts.ts'
import {ComponentManager, readComponentDescriptor, componentMeaning, type ComponentPackage, type ComponentRecord, type ComponentPresentation, type ComponentCredential} from '../machine/components.ts'
import {packageContent} from '../machine/package.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {reference, isReference, type Reference} from '../machine/memory/memory.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {readPackageSource, verifyPackageBytes} from '../adapters/packages/source.ts'
import type {ComponentProfile, ProfileCapability} from './profile.ts'
import type {SecretResolver} from '../machine/secrets.ts'
import type {Services} from '../machine/services.ts'
import type {BoundComponent} from './contracts.ts'
import type {HostChannel} from '../server/channel.ts'
import type {Clock} from '../machine/control/clock.ts'
import {Component} from '../machine/component.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ComponentView} from '../machine/ui/components.ts'
import {validateSchema, validateValue, type Schema} from '../machine/control/tool-definition.ts'
import {isModelOperationResource, type ModelOperationResource} from '../machine/models/resource.ts'
import {programEntry} from '../adapters/workspace/program.ts'
import {directoryBundleLimits, readDirectory} from '../adapters/workspace/directory.ts'

export type ModuleDefinition = Readonly<{implementation: 'host-module-v1'; program: Reference; entry: string;
  dependencies: readonly string[]; capabilities: readonly string[]; presentation: ComponentPresentation;
  credentials?: readonly ComponentCredential[]; secretUses?: readonly string[]; configuration?: Schema; defaults?: Json; optionalDependencies?: readonly string[]; contracts?: readonly string[]}>

export type ComponentDefinition = Readonly<{implementation: 'component-v1';
  credentials?: readonly ComponentCredential[]; secretUses?: readonly string[]; configuration?: Schema;
  presentation?: ComponentPresentation;
  defaults?: Json;
  optionalDependencies?: readonly string[]; contracts?: readonly string[];
  dependencies: readonly string[];
  views?: readonly Readonly<{id: string; title: string; profile: string}>[];
  services: Readonly<Record<string, Readonly<{driver: string; configuration: Json}>>>;
  capabilities: Readonly<Record<string, Readonly<{profile: string; definition: Json; service?: string}>>>}>
const validName = (value: string) => /^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/.test(value)

// Source compilation checks the closed package and structural contracts only.
// Acquisition/activation supplies the receiving host's profiles and validates
// actual supported capability definitions before publishing anything.
export function readComponentPackage(bytes: Uint8Array, profiles?: readonly ComponentProfile[]) {
  const {memory, root} = importBundle(bytes), content = packageContent(ref => memory.get(ref), root)
  if (!content.package) throw new Error('Component release requires package-v1 distribution metadata')
  const value = memory.get(content.root)
  if (isObject(value) && value.implementation === 'host-module-v1') {
    if (!hasKeys(value, ['implementation', 'program', 'entry', 'dependencies', 'capabilities', 'presentation',
      ...['configuration', 'defaults', 'contracts', 'optionalDependencies', 'credentials', 'secretUses'].filter(key => key in value)])
      || !isReference(value.program!) || typeof value.entry !== 'string' || !value.entry.endsWith('.mjs')) throw new Error('Host modules require an exact program directory and an ESM .mjs entry')
    const bytes = exportBundle(memory, value.program.$ref, directoryBundleLimits)
    programEntry(bytes, value.entry, false)
    if (readDirectory(bytes).directory.children.some(child => child.name === 'berry-sdk.mjs')) throw new Error('berry-sdk.mjs is reserved for the published host SDK')
    const definition = immutable(value) as ModuleDefinition
    const descriptor = readComponentDescriptor({id: content.package.name, revision: root, release: reference(root), execution: 'host-module-v1',
      dependencies: definition.dependencies, capabilities: definition.capabilities, presentation: definition.presentation,
      ...(definition.credentials ? {credentials: definition.credentials} : {}),
      ...(definition.secretUses ? {secretUses: definition.secretUses} : {}),
      ...(definition.configuration ? {configuration: definition.configuration} : {}),
      ...(definition.optionalDependencies ? {optionalDependencies: definition.optionalDependencies} : {}),
      ...(definition.contracts ? {contracts: definition.contracts} : {}),
      ...(definition.defaults !== undefined ? {defaults: definition.defaults} : {})})
    return {descriptor, definition, distribution: content.package}
  }
  if (!isObject(value) || !hasKeys(value, ['implementation', 'dependencies', 'services', 'capabilities', ...['configuration', 'views', 'presentation', 'defaults', 'contracts', 'optionalDependencies', 'credentials', 'secretUses'].filter(key => key in value)]) || value.implementation !== 'component-v1'
    || !Array.isArray(value.dependencies) || value.dependencies.length > 32 || value.dependencies.some(item => typeof item !== 'string' || !item)
    || new Set(value.dependencies).size !== value.dependencies.length
    || !isObject(value.services) || Object.keys(value.services).length > 8 || !isObject(value.capabilities) || Object.keys(value.capabilities).length > 64)
    throw new Error('Invalid component-v1 release')
  if (value.configuration !== undefined) validateSchema(value.configuration as Schema)
  for (const [name, service] of Object.entries(value.services)) {
    if (!validName(name) || !isObject(service) || !hasKeys(service, ['driver', 'configuration']) || typeof service.driver !== 'string' || !validName(service.driver)
      || !isObject(service.configuration)) throw new Error('Component service requires a driver and exact configuration')
  }
  if (value.views !== undefined && (!Array.isArray(value.views) || value.views.length > 16
    || value.views.some(view => !isObject(view) || !hasKeys(view, ['id', 'title', 'profile']) || typeof view.id !== 'string' || !validName(view.id)
      || typeof view.title !== 'string' || !view.title || view.title.length > 256 || typeof view.profile !== 'string' || !/^[a-zA-Z0-9._:/-]{1,128}$/.test(view.profile))
    || new Set(value.views.map(view => (view as {id: string}).id)).size !== value.views.length)) throw new Error('Invalid component views')
  for (const [name, capability] of Object.entries(value.capabilities)) {
    if (!validName(name) || !isObject(capability) || !hasKeys(capability, ['profile', 'definition', ...('service' in capability ? ['service'] : [])])
      || typeof capability.profile !== 'string' || capability.definition === undefined
      || capability.service !== undefined && (typeof capability.service !== 'string' || !Object.hasOwn(value.services, capability.service)))
      throw new Error('Invalid component capability declaration')
    if (profiles) {
      const profile = profiles.find(profile => profile.id === capability.profile)
      if (!profile) throw new Error('Unsupported component capability profile: ' + capability.profile)
      profile.validate(capability.definition)
    }
  }
  const definition = immutable(value) as ComponentDefinition
  const descriptor = readComponentDescriptor({id: content.package.name, revision: root, release: reference(root),
    dependencies: definition.dependencies, capabilities: Object.keys(value.capabilities),
    ...(definition.credentials ? {credentials: definition.credentials} : {}),
    ...(definition.secretUses ? {secretUses: definition.secretUses} : {}),
    ...(definition.configuration ? {configuration: definition.configuration} : {}),
    ...(definition.presentation ? {presentation: definition.presentation} : {}),
    ...(definition.optionalDependencies ? {optionalDependencies: definition.optionalDependencies} : {}),
    ...(definition.contracts ? {contracts: definition.contracts} : {}),
    ...(definition.defaults !== undefined ? {defaults: definition.defaults} : {})})
  if (descriptor.contracts?.includes('secret-store-v1')) throw new Error('Secret storage requires a trusted host module that contributes SecretStore; declarative execution profiles do not provide custody')
  return {descriptor, definition, distribution: content.package}
}

export async function acquireComponent(machine: ComponentContent, manager: ComponentManager, profiles: readonly ComponentProfile[],
  source: string, integrity: string, signal: AbortSignal): Promise<ComponentPackage> {
  const bytes = await readPackageSource(source, signal)
  verifyPackageBytes(bytes, integrity)
  const {descriptor} = readComponentPackage(bytes, profiles)
  await machine.admit(bytes)
  await manager.publish(descriptor, signal)
  return descriptor
}

// This implementation owns a packaged component's binding and exact service
// references. Services remains the only owner of process intent and recovery.
type PackageCapabilities = BoundComponent & Readonly<{models: readonly ModelOperationResource[]}>

export class PackageComponent extends Component<PackageCapabilities> {
  readonly #capabilities: ProfileCapability[] = []
  #views: readonly ComponentView[] = []
  get views(): readonly ComponentView[] {return this.#views}
  readonly #machine: ComponentContent
  readonly #access: BindingContext
  readonly #record: ComponentRecord
  readonly #profiles: readonly ComponentProfile[]
  readonly #secrets: (uses: readonly Readonly<{name: string; destination: string}>[]) => SecretResolver
  readonly #clock: Clock
  readonly #services: Services | undefined
  constructor(access: BindingContext, record: ComponentRecord, profiles: readonly ComponentProfile[],
    secrets: (uses: readonly Readonly<{name: string; destination: string}>[]) => SecretResolver, clock: Clock, services?: Services) {
    super(record.id)
    this.#access = access; this.#machine = access.content; this.#record = record; this.#profiles = profiles
    this.#secrets = secrets; this.#clock = clock; this.#services = services
  }
  async start(): Promise<PackageCapabilities> {
    const machine = this.#machine, record = this.#record, profiles = this.#profiles,
      secrets = this.#secrets, clock = this.#clock, services = this.#services
    const selected = record.selection!
    const parsed = readComponentPackage(await machine.export(selected.package.release!.$ref), profiles)
    if (componentMeaning(parsed.descriptor) !== componentMeaning(selected.package)) throw new Error('Selected component descriptor does not match its retained release')
    if (parsed.definition.implementation !== 'component-v1') throw new Error('This component uses a different execution profile')
    const {definition} = parsed, configuration = selected.configuration
    if (definition.configuration) validateValue(configuration, definition.configuration, '$.configuration')
    const object = isObject(configuration) ? configuration : {}
    if (object.services !== undefined && !isObject(object.services) || object.connections !== undefined && !isObject(object.connections))
      throw new Error('Declared services and connections use named objects')
    const settings = (object.services ?? {}) as Record<string, Json>, connections = (object.connections ?? {}) as Record<string, Json>
    if (Object.keys(settings).some(name => !Object.hasOwn(definition.services, name))) throw new Error('Configuration names an undeclared component service')
    const owners = new Map<string, {configuration: Json; service?: string; error?: string; opening?: Promise<void>}>()
    for (const [name, service] of Object.entries(definition.services)) {
      if (!services || settings[name] !== undefined && !isObject(settings[name])) throw new Error('Component requires Services and object settings: ' + name)
      const settingsValue = (settings[name] ?? {}) as Record<string, Json>
      if (Object.keys(settingsValue).some(key => Object.hasOwn(service.configuration as object, key))) throw new Error('Installation settings cannot replace a package-owned service setting')
      owners.set(name, {configuration: immutable({...service.configuration as Record<string, Json>, ...settingsValue})})
    }
    const open = (name: string): Promise<void> => {
      const owner = owners.get(name)!
      return owner.opening ??= (async () => {
        try {
          const request = 'component:' + address({id: record.id, version: record.version, service: name})
          await services!.open()
          const observed = services!.observe(request)
          const retained = isObject(observed) && typeof observed.id === 'string' ? await services!.record(observed.id) : undefined
          const receipt = await services!.start(record.id + ':' + name, definition.services[name]!.driver, owner.configuration, true,
            request, undefined, undefined, {id: record.id, version: record.version}, undefined, retained?.binding, {limit: 5, delay_ms: 500})
          owner.service = receipt.id
          if (receipt.status !== 'running') throw new Error(receipt.reason ?? 'Component service is ' + receipt.status)
        } catch (error) {owner.error = error instanceof Error ? error.message : 'Component service activation failed'; throw error}
      })()
    }
    const bindings: Binding[] = [], models: ModelOperationResource[] = []
    for (const [name, capability] of Object.entries(definition.capabilities)) {
      const profile = profiles.find(profile => profile.id === capability.profile)!
      const resolver = secrets(profile.credentials?.(capability.definition, connections) ?? [])
      const instance = await profile.bind(
      {component: record.id, id: name, identity: address({release: selected.package.revision, configuration: selected.configuration ?? null})}, capability.definition, connections, resolver, async () => {
        if (capability.service) {
          await open(capability.service)
          const owner = owners.get(capability.service)!
          const observation = (await services!.list()).find(item => isObject(item) && item.id === owner.service)
          if (!isObject(observation) || observation.desired !== 'running' || observation.status !== 'running') throw new Error('Component service is not running; no replacement was started')
        }
      }, this.#access, configuration, capability.service ? async () => {
        await open(capability.service!)
        return {services: services!, id: owners.get(capability.service!)!.service!}
      } : undefined)
      this.#capabilities.push(instance)
      const binding = instance.value
      if (binding.id !== record.id + '.' + name) throw new Error('Capability profile returned a different identity')
      if (isModelOperationResource(binding)) models.push(binding)
      else bindings.push({...binding, version: address({release: selected.package.revision, configuration: selected.configuration ?? null, binding: binding.version})})
    }
    const resource: HostChannel = {name: 'component-' + address(record.id).slice(7, 39),
      open: async () => {for (const name of owners.keys()) await open(name).catch(() => {}); await Promise.all(this.#capabilities.map(instance => instance.open?.()))},
      read: async signal => {
        signal.throwIfAborted()
        return {id: record.id, revision: selected.package.revision, version: record.version,
          services: await Promise.all([...owners].map(async ([name, owner]) => ({name, service: owner.service ?? null, error: owner.error ?? null,
            observation: owner.service ? await services!.read(owner.service) ?? null : null}))) }
      },
      send: async () => {throw new Error('Use component selection for installation changes and the services resource for exact service observations')},
      async *subscribe(signal) {while (!signal.aborted) {yield await this.read(signal); await clock.wait(1000, signal)}},
    }
    this.#views = (definition.views ?? []).map(view => ({...view, resource: resource.name}))
    const instances = this.#capabilities
    Object.freeze(models)
    return {bindings, models, channels: [resource], get resources() {return [...models, ...instances.flatMap(instance => instance.resources ?? [])]}}
  }
  override async close(): Promise<void> {
    const errors: unknown[] = []
    for (const instance of this.#capabilities.splice(0).reverse()) try {await instance.close?.()} catch (error) {errors.push(error)}
    if (errors.length) throw new AggregateError(errors, 'Component capability cleanup is unconfirmed')
  }
}
