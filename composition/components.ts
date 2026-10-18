import {targetOf,type Binding} from '../machine/control/step.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Resource, type ResourceDescription, type ResourceObservation} from '../machine/resource.ts'
import {RealtimeAudioResource} from '../machine/realtime-audio.ts'
import {RealtimeAudioChannel, audioAttachments} from './realtime-audio.ts'
import type {AudioAttachments} from '../machine/audio-attachment.ts'
import {Device, type DeviceDescription} from '../machine/device.ts'
import {MailResource, type MailResourceDescription} from '../machine/mail.ts'
import {address, encode, immutable} from '../machine/memory/value.ts'
import type {Machine} from '../machine/machine.ts'
import type {StateWrite} from '../machine/history/state.ts'
import {isObject} from '../utils/object.ts'
import {ComponentScope, type Component, type ComponentInstance} from '../machine/component.ts'
import {ComponentManager, type ComponentPackage, type ComponentPlan, type ComponentObservation} from '../machine/components.ts'
import {componentCapabilities} from '../machine/component-capabilities.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import type {SandboxConfiguration} from '../components/sandbox/contract.ts'
import {sandboxEndpoint, type SandboxEndpoint} from '../adapters/sandbox/connection.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Secrets, type SecretKeyProtection} from '../machine/secrets.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import type {JavaScriptPool, CodeUse} from '../adapters/code/pool.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {existsSync, realpathSync, statSync} from 'node:fs'
import {resolve, dirname, basename, relative, sep} from 'node:path'
import {workspaceBuildInput} from './build.ts'
import {HttpServiceDriver} from './http-service.ts'
import {htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer, createJsonRenderer, type UIRenderer} from './ui-renderers.ts'
import {UIHost} from './ui-host.ts'
import {readCapturedCatalogs} from '../adapters/json-render/catalog.ts'
import {Hosting} from './hosting.ts'
import {Logger, logError} from '../utils/log.ts'
import {retainDelegatedBindings} from './delegated-bindings.ts'
import type {Target} from '../machine/control/call.ts'
import {Communication, communicationNames, type ConfiguredExecutions} from './communication.ts'
import {Notifications} from './notifications.ts'
import {sessionTools} from './session.ts'
import {stateTools} from '../machine/state.ts'
import {contextTool} from './context.ts'
import {machineTool} from './machine-description.ts'
import {userProfileTool} from './user-profile.ts'
import {importCredentials, credentialCandidates, type CredentialImport} from './credential-import.ts'
import {ComponentAdministration} from './component-resource.ts'
import {SecretAdministration} from './secret-resource.ts'
import {MachineConfiguration} from './configuration.ts'
import {HarnessDiscovery} from './harnesses.ts'
import {ComponentModule, type ComponentConstructor} from '../components/module.ts'
import {PackageComponent, readComponentPackage} from '../components/package.ts'
import type {ComponentProfile} from '../components/profile.ts'
import type {Services} from '../machine/services.ts'
import type {Schedules} from '../machine/schedules.ts'
import type {ComponentHost, ComponentSource, ComponentType} from '../components/host.ts'
import {readContributions, contributionNames, matchesContribution, overlappingContribution} from '../components/descriptor.ts'
import {CloudAccount, openCloudAccount} from './cloud-account.ts'
import type {HostedAccount} from '@berry/cloud-client/machines'
import type {InstalledComponentView} from '../machine/ui/components.ts'
import {readModelInventory, type ModelProvider} from '../machine/models/provider.ts'
import type {ModelCatalog} from '../machine/models/catalog.ts'
import {isModelOperationResource, type ModelOperationResource, type ModelResourceDescription} from '../machine/models/resource.ts'
import type {MachineComponents} from './component-bindings.ts'
import type {BoundComponent, ComponentContribution, ComponentContributions} from '../components/contracts.ts'
import {ComponentAccess} from './component-access.ts'
import {distribution, defaultConfiguration} from './distribution.ts'
import type {HostConfiguration} from './machine-config.ts'
import type {Declared} from './component-bindings.ts'
import {readConnectionAccess, type ConnectionAccess} from './connection-access.ts'
import type {HostChannel} from '../server/channel.ts'

export type HostOptions = Readonly<{workspace: string; environment: Readonly<Record<string, string>>; state: string;
  workspaceIdentity?: string;
  codePool?: JavaScriptPool;
  hostedAccount?: HostedAccount;
  accountReopenRequired?(): void;
  keyProtection?: SecretKeyProtection; sandbox?: SandboxConfiguration; sandboxEndpoint?: SandboxEndpoint; dockerEnvironment?: Readonly<Record<string, string>>;
  access?: ConnectionAccess; credentialEnvironment?: Readonly<Record<string, string>>; credentials?: readonly CredentialImport[]; browserEndpoint?: string}>
export type ComponentRegistration = Readonly<{targets: readonly string[]; component: Component<ComponentContribution>;
  revision?: string; steps?: readonly string[]; contributes?: ComponentContributions}>
type ComponentAdmission = Readonly<{id: string; dependencies: readonly string[]; targets: readonly string[];
  contributes?: ComponentContributions; registration: Promise<ComponentRegistration | undefined>}>

async function joinAdmissions(admissions: Iterable<Promise<void>>): Promise<void> {
  const results = await Promise.allSettled(admissions)
  const failed = results.find(result => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
}

const uiNames = ["machine.ui.publish", "machine.ui.inspect", "machine.ui.unpublish", "machine.ui.update", "machine.ui.send", "machine.ui.call", "machine.user.request", "machine.user.respond", "machine.user.terminal"]
const sessionNames = ["machine.session.read", "machine.session.state.read", "machine.session.state.write"]
const hostingNames = ["machine.service.serve", "machine.service.start", "machine.service.replace", "machine.service.connect", "machine.service.write", "machine.service.inspect", "machine.service.stop", "machine.schedule.create", "machine.schedule.inspect", "machine.schedule.pause", "machine.schedule.resume", "machine.schedule.update", "machine.schedule.next", "machine.schedule.authorize"]
const internalNames = [...uiNames, ...sessionNames, ...hostingNames, ...communicationNames, "machine.notification.publish", "machine.state.read", "machine.state.write", "machine.context.read", "machine.catalog.read", "machine.secret.list"]
const suppliedObservation: ResourceObservation = Object.freeze({at: null, complete: true, scope: 'supplied objects only; external inventory is not observed', status: 'observed'})

function physicalPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(physicalPath(dirname(path)), basename(path))
}

// Describe the admitted supplier's current facts, never an independent resource
// selection or authority table. Family owners retain operations and lifetimes.
function describeResources(component: string, resources: readonly Resource[]): readonly (ResourceDescription | DeviceDescription | ModelResourceDescription | MailResourceDescription)[] {
  const ids = new Set<string>()
  return immutable(resources.map(resource => {
    if (!(resource instanceof Resource) || resource.component !== component || typeof resource.id !== 'string'
      || !resource.id.trim() || resource.id.length > 512 || ids.has(resource.id)) throw new Error('Invalid or duplicate supplied resource: ' + component)
    ids.add(resource.id)
    const interfaces = resource.interfaces
    if (!Array.isArray(interfaces) || interfaces.some(contract => !contract || typeof contract.name !== 'string'
      || !contract.name.trim() || contract.name.length > 128 || !Number.isSafeInteger(contract.version) || contract.version < 1)
      || new Set(interfaces.map(contract => contract.name + '@' + contract.version)).size !== interfaces.length) throw new Error('Invalid supplied resource interfaces: ' + component + '/' + resource.id)
    return {component, id: resource.id, identity: resource.identity, interfaces: interfaces.map(({name, version}) => ({name, version})),
      ...(resource instanceof Device ? {device: resource.description.device} : {}),
      ...(resource instanceof MailResource ? {mail: resource.description.mail} : {}),
      ...(isModelOperationResource(resource) ? {model: resource.descriptor,
        ...(resource.unavailable === undefined ? {} : {unavailable: resource.unavailable})} : {})}
  }))
}

// HTTP borrows observations. Component acquisition and cleanup never belong to
// opening a listener; the attachment starts and joins those owned operations.
class BorrowedChannel implements HostChannel {
  readonly name: string
  readonly #resource: HostChannel
  readonly #open: HostChannel['open']
  #opening: Promise<void> | undefined
  readonly stream?: NonNullable<HostChannel['stream']>
  readonly callback?: NonNullable<HostChannel['callback']>
  constructor(resource: HostChannel) {
    this.#resource = resource; this.name = resource.name
    this.#open = resource.open?.bind(resource)
    if (resource.stream) this.stream = resource.stream.bind(resource)
    if (resource.callback) this.callback = resource.callback.bind(resource)
  }
  acquire(): Promise<void> {return this.#opening ??= Promise.resolve().then(() => this.#open?.())}
  read(signal: AbortSignal) {return this.#resource.read(signal)}
  send(value: Parameters<HostChannel['send']>[0], signal: AbortSignal) {return this.#resource.send(value, signal)}
  subscribe(signal: AbortSignal) {return this.#resource.subscribe(signal)}
}

type Attachment = {
  retainedBindings: Map<string, Binding>
  harnesses?: HarnessDiscovery
  audio?: AudioAttachments
  secrets: Secrets; manager: ComponentManager; channels: HostChannel[];
  authority: MachinePermissions;
  providers: readonly ModelProvider[]; unavailable: string[];
  catalog?: ModelCatalog
  environment: ReadonlyMap<string, string>;
  observations(signal: AbortSignal, details?: boolean): Promise<readonly ComponentObservation[]>
  resident(): boolean
  refreshResources(id: string, signal: AbortSignal): Promise<void>
  activate(ids: readonly string[], signal: AbortSignal): Promise<void>
  administration?: readonly HostChannel[]
  models(): readonly ModelOperationResource[]
  services?: Services
  schedules?: Schedules
  scope: ComponentScope
  views: InstalledComponentView[]
}

type AdmittedContribution = Readonly<{registration: ComponentRegistration; value: ComponentContribution;
  attached?: ComponentInstance<BoundComponent>; scoped: readonly Binding[]; models: readonly ModelOperationResource[]}>

// One machine attachment owns construction, publication and joined release.
// A withdrawn attachment remains owned until cleanup is confirmed; an uncertain
// cleanup cannot become a successful release or authorize a replacement.
class ComponentAttachment {
  readonly #lifetime = new AbortController()
  readonly #owners: (() => Promise<void>)[] = []
  readonly #acquisitions: Promise<void>[] = []
  #opening: Promise<readonly Binding[]> | undefined
  #activating: Promise<void> = Promise.resolve()
  #closing: Promise<void> | undefined
  #value: Attachment | undefined
  #status: 'binding' | 'ready' | 'closing' | 'closed' | 'unknown' = 'binding'

  get signal(): AbortSignal {return this.#lifetime.signal}
  get status() {return this.#status}
  get current(): Attachment | undefined {return this.#status === 'binding' || this.#status === 'ready' ? this.#value : undefined}
  get scope(): ComponentScope | undefined {return this.#value?.scope}
  own(owner: {close(): Promise<void>}): void {
    if (this.#status === 'closed' || this.#status === 'unknown') throw new Error('Machine attachment is closed')
    this.#owners.push(owner.close.bind(owner))
  }
  acquire(channel: BorrowedChannel, log: Logger): void {
    this.signal.throwIfAborted()
    const started = log.time(), targetId = address(channel.name)
    this.#acquisitions.push(channel.acquire().then(() => {
      log.emit('info', 'component.resources', {targetId, durationMs: log.elapsed(started), outcome: this.signal.aborted ? 'cancelled' : 'completed'})
    }, error => {
      log.emit(this.signal.aborted ? 'info' : 'warn', 'component.resources', {...logError(error), targetId,
        durationMs: log.elapsed(started), outcome: this.signal.aborted ? 'cancelled' : 'failed'})
    }))
  }
  capture(value: Attachment): void {
    if (this.#value) throw new Error('Machine contributions are already captured')
    this.#value = value
  }
  open(build: () => Promise<readonly Binding[]>): Promise<readonly Binding[]> {
    if (this.#opening) throw new Error('Machine attachment is already binding')
    this.#opening = Promise.resolve().then(build)
    return this.#opening.then(bindings => {
      this.signal.throwIfAborted()
      if (!this.#value) throw new Error('Machine contributions were not captured')
      this.#status = 'ready'
      return bindings
    }).catch(async error => {
      try {await this.close()}
      catch (cleanup) {throw new AggregateError([error, cleanup], 'Component bootstrap failed and cleanup is unconfirmed')}
      throw error
    })
  }
  activate(ids: readonly string[], signal: AbortSignal): Promise<void> {
    if (this.#status !== 'ready' || !this.current) return Promise.reject(new Error('Machine components are not ready for a configuration change'))
    const selected = Object.freeze([...ids]), lifetime = AbortSignal.any([signal, this.signal])
    return this.#activating = this.#activating.catch(() => {}).then(() => {
      lifetime.throwIfAborted()
      if (!this.current) throw new Error('Machine components are unavailable')
      return this.current.activate(selected, lifetime)
    })
  }
  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#status = 'closing'
    this.#lifetime.abort(new Error('Machine components are closing'))
    return this.#closing = Promise.resolve().then(async () => {
      // Join raw construction, not its public failure/cleanup continuation.
      await this.#opening?.catch(() => {})
      await this.#activating.catch(() => {})
      const errors: unknown[] = []
      for (const close of [...this.#owners].reverse()) try {await close()} catch (error) {errors.push(error)}
      await Promise.allSettled(this.#acquisitions)
      this.#status = errors.length ? 'unknown' : 'closed'
      if (errors.length) throw new AggregateError(errors, 'Machine attachment cleanup is unconfirmed')
    })
  }
}

// A component the machine's declaration installed is a system part and follows
// the revision the installed app declares, as the app's bundled agents do,
// keeping the person's configuration, dependencies, trust and disabled choice.
// It moves only while it is still on the revision the app last applied, and
// only when the app's revision serves every capability and contract of the
// selected one or the selected one is no longer shipped: a shipped predecessor
// whose Tools the newer revision renamed stays until the person reviews the
// update. A removal stays. What the app last applied is written with the
// selection; a failed move keeps the earlier selection with its reason and is
// tried again at the next opening.
async function followComponents(machine: Machine, manager: ComponentManager, selected: HostConfiguration['packages'], declared: Declared,
  signal: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const state = machine.state!, failures = new Map<string, string>()
  let held = await state.get('machine.configuration', 'components.declared')
  const value = held.value as {distribution?: unknown; components?: unknown} | undefined
  if (held.version && (!isObject(value) || value.distribution !== null && typeof value.distribution !== 'string' || !isObject(value.components)
    || Object.values(value.components).some(revision => typeof revision !== 'string'))) throw new Error('Invalid retained declared components')
  if (held.version && value!.distribution === declared.distribution) return failures
  const applied: Record<string, string> = held.version ? {...value!.components as Record<string, string>} : {}
  const previous = held.version ? value!.distribution as string | null : null
  const record = (root: string | null): StateWrite => ({namespace: 'machine.configuration', key: 'components.declared', version: held.version,
    value: {distribution: root, components: {...applied}}})
  const app = declared.packages()
  for (const request of selected) {
    if (request.content || request.component) continue
    const id = request.id ?? distribution.component(request.package)?.package.id
    const own = app.find(item => !item.content && !item.component && (item.id ?? distribution.component(item.package)?.package.id) === id)
    const shipped = own && distribution.component(own.package)?.package
    if (id === undefined || !shipped) continue
    const current = await manager.read(id), chosen = current.selection
    if (!chosen || chosen.package.id !== shipped.id) continue
    const revision = chosen.package.revision
    if (revision === shipped.revision || applied[id] !== undefined && applied[id] !== revision) {
      if (revision === shipped.revision) applied[id] = revision
      continue
    }
    const serves = chosen.package.capabilities.every(name => shipped.capabilities.includes(name))
      && (chosen.package.contracts ?? []).every(name => shipped.contracts?.includes(name))
    if (!serves && manager.packages.some(item => item.id === shipped.id && item.revision === revision)) continue
    const last = applied[id]
    try {
      const write = await manager.selectionWrite(id, current.version, {package: shipped.id, revision: shipped.revision, enabled: chosen.enabled,
        ...(chosen.configuration === undefined ? {} : {configuration: chosen.configuration}), dependencies: chosen.dependencies,
        ...(chosen.trusted === undefined ? {} : {trusted: chosen.trusted})})
      applied[id] = shipped.revision
      held = (await state.setBatch([write, record(previous)], signal, [{namespace: 'selected.installations', key: id, version: 0}]))[1]!
    } catch (error) {
      if (last === undefined) delete applied[id]
      else applied[id] = last
      if (signal.aborted) throw error
      failures.set(id, `The app's revision ${shipped.revision} could not be selected: ${error instanceof Error ? error.message : 'selection failed'}`)
    }
  }
  await state.setBatch([record(failures.size ? previous : declared.distribution)], signal)
  return failures
}

// Host assembly connects machine modules and installed capabilities. It never
// turns application execution, UI or language helpers into component packages.
export class HostComponents implements MachineComponents {
  readonly #log: Logger
  readonly managed = true
  readonly #options: HostOptions | undefined
  readonly #renderers: readonly UIRenderer[]
  readonly #access: ConnectionAccess
  readonly #clock = new SystemClock()
  readonly #extensions: readonly ComponentRegistration[]
  readonly #profiles: readonly ComponentProfile[]
  readonly #shared = new Map<HostChannel, BorrowedChannel>()
  readonly #attachments = new Map<Machine, ComponentAttachment>()
  #registered: readonly ComponentRegistration[] = []
  #packages: readonly ComponentPackage[] = []
  #host: ComponentScope | undefined
  #workspace: Workspace | undefined
  #code: CodeUse | undefined
  #context: ComponentHost | undefined
  readonly #types: readonly ComponentSource[]
  readonly #configuration: HostConfiguration
  #opening: Promise<this> | undefined
  #closing: Promise<void> | undefined

  constructor(options?: HostOptions, renderers: readonly UIRenderer[] = [htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer],
    configuration: HostConfiguration = {packages: defaultConfiguration.packages}, registrations: readonly ComponentRegistration[] = [], profiles: readonly ComponentProfile[] = distribution.profiles, types: readonly (ComponentType | ComponentSource)[] = [], log = Logger.silent()) {
    this.#log = log
    this.#configuration = immutable(configuration)
    if (options) {
      const {keyProtection, hostedAccount, accountReopenRequired, codePool, ...settings} = options
      this.#options = Object.freeze({...immutable(settings),
        ...(codePool ? {codePool} : {}),
        ...(keyProtection ? {keyProtection} : {}), ...(hostedAccount ? {hostedAccount} : {}),
        ...(accountReopenRequired ? {accountReopenRequired} : {})})
    }
    this.#renderers = renderers
    this.#access = readConnectionAccess(options?.access ?? {})
    this.#extensions = Object.freeze(registrations.map(item => Object.freeze({...item, targets: Object.freeze([...item.targets]),
      ...(item.steps ? {steps: Object.freeze([...item.steps])} : {}),
      ...(item.contributes ? {contributes: contributionNames(readContributions(item.contributes), item.component.id)} : {})})))
    this.#profiles = Object.freeze([...profiles])
    if (profiles.some(profile => !profile.id) || new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Component profile IDs must be unique')
    this.#types = Object.freeze([...distribution.types, ...types].map(type => Object.freeze({package: immutable(type.package),
      ...('load' in type ? {load: type.load.bind(type)} : {load: async () => type}),
      ...(type.contributes ? {contributes: readContributions(type.contributes)} : {})})))
  }

  #scoped(id: string) {return Object.entries(this.#access).filter(([, scope]) => scope.component === id)}

  open(): Promise<this> {
    if (this.#closing) return Promise.reject(new Error('Host components are closing'))
    return this.#opening ??= (async () => {
      try {
        const options = this.#options
        const statePath = options ? physicalPath(resolve(options.state)) : undefined
        if (options) {
          const workspace = this.#workspace = new Workspace(options.workspace, options.sandbox?.workspaceMB, options.workspaceIdentity)
          const state = relative(workspace.root, statePath!)
          if (!state || state !== '..' && !state.startsWith('..' + sep)) throw new Error('Machine state must be outside the workspace')
          if (options.sandbox?.workspaceMB !== undefined) {
            let parent = statePath!
            while (!existsSync(parent)) parent = dirname(parent)
            if (statSync(parent).dev === statSync(workspace.root).dev) throw new Error('Machine state must be outside the bounded workspace filesystem so disk exhaustion cannot block History')
          }
        }
        this.#code = options?.codePool?.open() ?? new JavaScript()
        this.#context = {clock: this.#clock, environment: options?.environment ?? {},
          ...(this.#workspace ? {workspace: this.#workspace} : {}),
          ...(statePath ? {state: statePath} : {}), ...(options?.sandbox ? {sandbox: options.sandbox} : {}),
          ...(options?.sandboxEndpoint ? {sandboxEndpoint: sandboxEndpoint(options.sandboxEndpoint)} : {}),
          ...(options?.dockerEnvironment ? {dockerEnvironment: options.dockerEnvironment} : {}),
          ...(options?.browserEndpoint ? {browserEndpoint: options.browserEndpoint} : {})}
        this.#registered = this.#extensions
        this.#packages = [...this.#types.map(type => type.package), ...this.#extensions.map(item => ({id: item.component.id,
          revision: item.revision ?? '1', dependencies: item.component.dependencies.map(dependency => dependency.id), capabilities: item.targets}))]
          .map(pkg => ({...pkg, capabilities: [...pkg.capabilities, ...this.#scoped(pkg.id).map(([id]) => id)]}))
        const offered = new Set(internalNames)
        for (const item of this.#packages) for (const name of item.capabilities.filter(name => !this.#access[name])) {
          if (name.startsWith('machine.') || internalNames.includes(name)) throw new Error('Reserved machine contribution: ' + name)
          offered.add(name)
        }
        for (const [name, scope] of Object.entries(this.#access)) {
          if (offered.has(name)) throw new Error('Scoped capability shadows an existing contribution: ' + name)
          if (!this.#packages.some(item => item.id === scope.component)) throw new Error('Connection access names an unavailable component: ' + scope.component)
        }
        if (new Set(this.#packages.map(item => address([item.id, item.revision]))).size !== this.#packages.length) throw new Error('Duplicate component package revision')
        this.#host = new ComponentScope(this.#registered.map(item => item.component), this.#log)
        return this
      } catch (error) {
        await this.#code?.close()
        await this.#workspace?.close()
        throw error
      }
    })()
  }
  get code(): CodeUse {if (!this.#code) throw new Error('Host bootstrap is not open'); return this.#code}
  get files() {return this.#workspace ? workspaceBuildInput(this.#workspace) : undefined}

  async #construct(attachment: ComponentAttachment, id: string, plan: ReadonlyMap<string, ComponentPlan>, instances: Map<string, Component<ComponentContribution>>, machine: Machine, grants: readonly string[], implementations: Map<string, {module: ComponentModule; opening: Promise<ComponentConstructor>}>, secrets: Secrets,
    construct: (id: string) => Promise<Component<ComponentContribution>>, scope: ComponentScope,
    account?: CloudAccount, services?: ComponentHost['services']): Promise<Component<ComponentContribution>> {
    if (instances.has(id)) return instances.get(id)!
    const entry = plan.get(id)
    if (!entry?.available || !entry.record.selection) throw new Error('Component dependency is unavailable: ' + id)
    const selected = entry.record.selection
    const source = this.#types.find(type => type.package.id === selected.package.id && type.package.revision === selected.package.revision)
    if (selected.package.execution === 'host-module-v1' && !implementations.has(id)) {
      // Installed module code would run beside other machines' kernels.
      if (this.#options?.sandboxEndpoint) throw new Error('A hosted machine runs no installed host module code: ' + selected.package.id)
      attachment.signal.throwIfAborted()
      const module = new ComponentModule(new ComponentAccess(machine, this.#clock, id, grants).content, entry.record)
      implementations.set(id, {module, opening: module.open(attachment.signal)})
    }
    const Type = await (implementations.get(id)?.opening ?? source?.load())
    attachment.signal.throwIfAborted()
    if (!Type) throw new Error('Shipped component implementation is unavailable: ' + selected.package.id)
    const dependencies = new Map(await Promise.all(Object.entries(selected.dependencies).map(async ([role, dependency]) =>
      [role, await construct(dependency)] as const)))
    attachment.signal.throwIfAborted()
    const component = new Type({...this.#context!, ...(selected.package.contracts?.includes('secret-store-v1') && this.#options?.keyProtection ? {keyProtection: this.#options.keyProtection} : {}), secrets: secrets.consumer(entry.record),
      ...(selected.package.credentials?.some(field => field.managed) ? {credentials: secrets.managed(entry.record)} : {}),
      ...(account ? {accountConnection: account.accountConnection.bind(account), accountModels: account.accountModels.bind(account)} : {}),
      ...(this.#options?.accountReopenRequired ? {reopenRequired: this.#options.accountReopenRequired} : {}), permissions: grants, ...(services ? {services} : {}), access: new ComponentAccess(machine, this.#clock, id, grants)}, entry.record, dependencies)
    const expected = new Set(dependencies.values())
    if (component.id !== id || component.dependencies.length !== expected.size || component.dependencies.some(dependency => !expected.has(dependency as Component<ComponentContribution>))) {
      await component.close()
      throw new Error('Component constructor changed its installation identity or declared dependencies')
    }
    try {scope.add([component])}
    catch (error) {
      try {await component.close()}
      catch (cleanup) {throw new AggregateError([error, cleanup], 'Component construction and cleanup failed')}
      throw error
    }
    instances.set(id, component)
    return component
  }

  async bind(machine: Machine, grants: readonly string[], configured: ConfiguredExecutions, configuration = this.#configuration,
    restored?: () => void | Promise<void>, supplied?: (bindings: readonly Binding[]) => void, declared?: Declared): Promise<readonly Binding[]> {
    grants = immutable(grants)
    configuration = immutable(configuration)
    if (this.#closing) throw new Error('Host components are closing')
    if (this.#attachments.has(machine)) throw new Error('Machine components are already bound')
    const attachment = new ComponentAttachment()
    this.#attachments.set(machine, attachment)
    try {return await attachment.open(async () => {
      await this.open()
      return this.#bind(attachment, machine, grants, configured, configuration, restored, supplied, declared)
    })}
    catch (error) {
      if (attachment.status === 'closed' && this.#attachments.get(machine) === attachment) this.#attachments.delete(machine)
      throw error
    }
  }

  async #bind(attachment: ComponentAttachment, machine: Machine, grants: readonly string[], configured: ConfiguredExecutions, configuration: HostConfiguration,
    restored?: () => void | Promise<void>, supplied?: (bindings: readonly Binding[]) => void, declared?: Declared): Promise<readonly Binding[]> {
    const wants = (names: readonly string[]) => configuration.capabilities === undefined || names.some(name => configuration.capabilities!.includes(name))
    const connectionScopes = (id: string) => this.#scoped(id).filter(([name]) => wants([name]))
    attachment.signal.throwIfAborted()
    const authority = new MachinePermissions(machine.state!)
    const permissions = await authority.initialize(grants)
    attachment.signal.throwIfAborted()
    grants = permissions.permissions
    const manager = await new ComponentManager(machine.state!, this.#packages).open()
    const initialization = await machine.state!.get('machine.configuration', 'components')
    // Existing selections (including removals) do not require the original
    // distribution to keep advertising every initially available release.
    // Interrupted initialization is resumed from the manager's retained list.
    const previouslyConfigured = initialization.value !== false && (!!initialization.version || (await manager.list()).length > 0)
    const initial = previouslyConfigured ? [] : configuration.packages
    for (const request of initial) if (request.component) {
      const {descriptor} = readComponentPackage(await machine.export(request.component.$ref), this.#profiles)
      if (request.package !== `${descriptor.id}@${descriptor.revision}`) throw new Error('Machine component selection differs from its captured package')
      await manager.publish(descriptor, attachment.signal)
    }
    await manager.initialize(initial.flatMap(request => {
      if (request.content) return []
      const at = request.package.lastIndexOf('@')
      const type = distribution.component(request.package)
      const pkg = type?.package ?? manager.packages.find(pkg => pkg.id === request.package.slice(0, at) && pkg.revision === request.package.slice(at + 1))
      if (!pkg) {
        if (distribution.manifest(request.package) || /^[./]/.test(request.package)) return []
        throw new Error('Configured component package is unavailable: ' + request.package)
      }
      return [{id: request.id ?? pkg.id, selection: {package: pkg.id, revision: pkg.revision, enabled: request.enabled ?? true,
        ...(request.config === undefined ? {} : {configuration: request.config}),
        ...(request.dependencies === undefined ? {} : {dependencies: request.dependencies}),
        ...(request.trusted === undefined ? {} : {trusted: request.trusted})}}]
    }))
    const following = declared ? await followComponents(machine, manager, configuration.packages, declared, attachment.signal) : new Map<string, string>()
    if (following.size) this.#log.emit('warn', 'component.follow', {machineId: machine.id, outcome: 'failed', count: following.size})
    const secrets = await Secrets.open(machine.state!, this.#context?.state ?? machine.id)
    attachment.own(secrets)
    attachment.signal.throwIfAborted()
    let account: Awaited<ReturnType<typeof openCloudAccount>> | undefined
    let accountFailure: string | undefined
    try {account = await openCloudAccount(machine, secrets, manager, this.#clock, this.#options?.hostedAccount, this.#options?.accountReopenRequired)}
    catch (error) {accountFailure = error instanceof Error ? error.message : 'Account access could not be opened'}
    if (account) attachment.own(account)
    attachment.signal.throwIfAborted()
    let hosting: Hosting | undefined
    const services = () => {if (!hosting) throw new Error('Component Services are not available'); return hosting.services}
    let plan = await manager.plan()
    const observations: ComponentObservation[] = [...plan].map(([id, entry]) => {
      const reason = [entry.reason, following.get(id)].filter(Boolean).join('. ')
      return {id, revision: entry.record.selection?.package.revision ?? null,
        appliedVersion: entry.record.version, status: entry.available ? 'pending' : 'unavailable', ...(reason ? {reason} : {})}
    })
    const available = (id: string) => plan.get(id)?.available === true && observations.find(item => item.id === id)?.status !== 'failed'
    const failed = (id: string, error: unknown) => {
      const observation = observations.find(item => item.id === id)!
      observation.status = 'failed'; observation.reason = error instanceof Error ? error.message : 'Component activation failed'
    }
    const instances = new Map<string, Component<ComponentContribution>>()
    const implementations = new Map<string, {module: ComponentModule; opening: Promise<ComponentConstructor>}>()
    const scope = new ComponentScope([], this.#log.with({machineId: machine.id}), attachment.signal)
    {
      // Modules are borrowed by the concrete components created from them.
      // Capture this owner before the scope so its code/files outlive users.
      attachment.own({close: async () => {
        const results = await Promise.allSettled([...implementations.values()].map(({module}) => module.close()))
        const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
        if (errors.length) throw new AggregateError(errors, 'Component module cleanup is unconfirmed')
      }})
      attachment.own(scope)
      const storage = (id: string) => plan.get(id)?.record.selection?.package.contracts?.includes('secret-store-v1') === true
      const constructing = new Map<string, Promise<Component<ComponentContribution>>>()
      const construct = (id: string): Promise<Component<ComponentContribution>> => {
        const existing = instances.get(id)
        if (existing) return Promise.resolve(existing)
        let opening = constructing.get(id)
        if (!opening) {
          opening = this.#construct(attachment, id, plan, instances, machine, grants, implementations, secrets, construct, scope,
            account, services)
          constructing.set(id, opening)
        }
        return opening
      }
      const contributions: AdmittedContribution[] = []
      let publishContribution: ((item: AdmittedContribution) => void) | undefined
      const channelNames = new Set(['account', 'configuration', 'components', 'secrets', 'ui', 'services', 'schedules', 'notifications', 'observations'])
      const driverNames = new Set(['http']), providerNames = new Set<string>(), bindingNames = new Set(internalNames), environmentNames = new Set<string>()
      const activated = new Set<string>()
      const activate = async (registration: ComponentRegistration, live = false) => {
        attachment.signal.throwIfAborted()
        if (activated.has(registration.component.id) || !available(registration.component.id)) return
        activated.add(registration.component.id)
        const owner = instances.has(registration.component.id) ? scope : this.#host!
        let release: (() => Promise<void>) | undefined
        let admitted: AdmittedContribution | undefined
        try {
          for (const dependency of registration.component.dependencies) if (!available(dependency.id)) throw new Error('Required component activation failed: ' + dependency.id)
          if (!instances.has(registration.component.id) && plan.get(registration.component.id)?.record.selection?.configuration !== undefined)
            throw new Error('A shared host contribution has no installation configuration contract')
          const supplied = await owner.activate(registration.component)
          attachment.signal.throwIfAborted()
          const bind = supplied.bind
          const boundInstance = await bind?.call(supplied, new ComponentAccess(machine, this.#clock, registration.component.id, grants))
          const close = boundInstance?.close?.bind(boundInstance)
          if (close) {
            let closing: Promise<void> | undefined
            release = () => closing ??= Promise.resolve().then(close)
            attachment.own({close: release})
          }
          attachment.signal.throwIfAborted()
          const bound = boundInstance?.value
          const contributedScope = supplied.scope, boundScope = bound?.scope, suppliedSecrets = supplied.secrets
          const suppliedRefresh = supplied.refreshResources, boundRefresh = bound?.refreshResources
          const suppliedObserve = supplied.observe, boundObserve = bound?.observe
          const boundBindingFor = bound?.bindingFor
          const supplier = Object.freeze({component: registration.component.id, configured: await manager.configured(registration.component.id)})
          const supply = (bindings: readonly Binding[]) => new Bindings(bindings.map(binding => ({...binding, supplier}))).implementations
          // Capture executable and configuration contributions once. Only the
          // observation of actual resources follows a supplier's live getter.
          const value: ComponentContribution = Object.freeze({
            bindings: Object.freeze(supply(supplied.bindings ?? [])),
            channels: Object.freeze([...supplied.channels ?? []]),
            drivers: Object.freeze([...supplied.drivers ?? []]),
            environment: immutable(supplied.environment ?? {}),
            views: immutable(supplied.views ?? []),
            providers: Object.freeze((supplied.providers ?? []).map(provider => {
              const id = provider.id
              if (id !== registration.component.id) throw new Error('Model provider must belong to its supplying component: ' + registration.component.id)
              const inventory = readModelInventory(provider.describe(), id), connect = provider.connect.bind(provider)
              return Object.freeze({id, describe: () => inventory, connect})
            })),
            ...(contributedScope ? {scope: contributedScope.bind(supplied)} : {}),
            ...(suppliedSecrets ? {secrets: suppliedSecrets} : {}),
            ...(suppliedRefresh ? {refreshResources: suppliedRefresh.bind(supplied)} : {}),
            ...(suppliedObserve ? {observe: suppliedObserve.bind(supplied)} : {}),
            get resources() {return supplied.resources ?? []},
            get resourceObservation() {return supplied.resourceObservation ?? suppliedObservation},
          })
          const attached: ComponentInstance<BoundComponent> | undefined = bound ? {value: Object.freeze({
            bindings: Object.freeze(supply(bound.bindings)),
            channels: Object.freeze([...bound.channels ?? []]),
            ...(boundScope ? {scope: boundScope.bind(bound)} : {}),
            ...(boundBindingFor ? {bindingFor: boundBindingFor.bind(bound)} : {}),
            ...(boundRefresh ? {refreshResources: boundRefresh.bind(bound)} : {}),
            ...(boundObserve ? {observe: boundObserve.bind(bound)} : {}),
            get resources() {return bound.resources ?? []},
            get resourceObservation() {return bound.resourceObservation ?? suppliedObservation},
          }), ...(release ? {close: release} : {})} : undefined
          const declared = [...value.bindings ?? [], ...attached?.value.bindings ?? []]
          if (declared.some(binding => !registration.targets.includes(binding.id))) throw new Error('Undeclared component contribution: ' + registration.component.id)
          const scopedDeclarations = connectionScopes(registration.component.id).map(([id, view]) => {
            const scope = value.scope ?? attached?.value.scope
            if (!scope) throw new Error('Component does not provide connection scopes: ' + registration.component.id)
            const binding = scope(id, view.connections)
            if (binding.id !== id) throw new Error('Scoped contribution changed its declared identity')
            return binding
          })
          const scoped = Object.freeze(supply([...declared, ...scopedDeclarations]).slice(declared.length))
          const resources = [...value.resources ?? [], ...attached?.value.resources ?? []]
          describeResources(registration.component.id, resources)
          const models = Object.freeze(resources.filter(isModelOperationResource))
          // Admit the contribution's roles before reserving names or publishing
          // ownership. Live additions support independent Tools and channels.
          if (live && (models.length || value.providers?.length || value.drivers?.length || value.secrets
            || Object.keys(value.environment ?? {}).length || value.views?.length
            || [...declared, ...scoped].some(binding => 'tool' in binding && binding.tool.metering)))
            throw new Error('This component contribution requires reopening the host')
          if (models.some(resource => !registration.targets.includes(resource.id))) throw new Error('Undeclared component model: ' + registration.component.id)
          const modelNames = [...(value.providers ?? []).flatMap(provider => readModelInventory(provider.describe(), provider.id).models.map(model => model.connection)),
            ...models.map(resource => resource.id)]
          if (registration.contributes) {
            const declaration = registration.contributes
            const roles = {channels: [...value.channels ?? [], ...attached?.value.channels ?? []].map(channel => channel.name),
              drivers: (value.drivers ?? []).map(driver => driver.name), providers: (value.providers ?? []).map(provider => provider.id),
              environment: Object.keys(value.environment ?? {})}
            for (const role of ['channels', 'drivers', 'providers', 'environment'] as const)
              if (roles[role].some(name => !(declaration[role] ?? []).some(pattern => matchesContribution(pattern, name))))
                throw new Error('Undeclared component ' + role + ' contribution: ' + registration.component.id)
            if (modelNames.some(name => ![...registration.targets, ...declaration.models ?? []].some(pattern => matchesContribution(pattern, name))))
              throw new Error('Undeclared component model connection: ' + registration.component.id)
          }
          const names = [...declared, ...scoped].map(binding => binding.id).concat(modelNames)
          if (new Set(names).size !== names.length || names.some(name => name.startsWith('machine.') || bindingNames.has(name))) throw new Error('Active capability name is already owned: ' + registration.component.id)
          if (Object.keys(value.environment ?? {}).some(name => environmentNames.has(name))) throw new Error('Active environment value is already owned: ' + registration.component.id)
          const channels = [...value.channels ?? [], ...attached?.value.channels ?? []].map(resource => resource.name)
          const drivers = (value.drivers ?? []).map(driver => driver.name)
          const providers = (value.providers ?? []).map(provider => provider.id)
          for (const [names, used] of [[channels, channelNames], [drivers, driverNames], [providers, providerNames]] as const)
            if (names.some(name => !name || used.has(name)) || new Set(names).size !== names.length) throw new Error('Duplicate or reserved component contribution: ' + registration.component.id)
          if (value.drivers?.some(driver => !/^[a-z][a-z0-9_-]{0,63}$/.test(driver.name) || !driver.version)) throw new Error('Invalid component service driver')
          if (value.secrets) {
            if (!storage(registration.component.id)) throw new Error('Secret storage requires the declared secret-store-v1 contract')
            secrets.admit(registration.component.id, plan.get(registration.component.id)!.record.selection!.package.presentation?.name ?? registration.component.id, value.secrets)
          } else if (storage(registration.component.id)) throw new Error('The secret storage component did not provide its family contract')
          for (const [names, used] of [[channels, channelNames], [drivers, driverNames], [providers, providerNames]] as const) for (const name of names) used.add(name)
          for (const name of names) bindingNames.add(name)
          for (const name of Object.keys(value.environment ?? {})) environmentNames.add(name)
          admitted = {registration, value, ...(attached ? {attached} : {}), scoped, models}
          contributions.push(admitted)
        } catch (error) {
          secrets.withdraw(registration.component.id)
          failed(registration.component.id, error)
          try {await release?.(); if (instances.has(registration.component.id)) await owner.reject(registration.component)}
          catch (cleanup) {failed(registration.component.id, new AggregateError([error, cleanup], 'Component admission failed and cleanup is unconfirmed'))}
        }
        // Publication has the machine attachment's lifetime. A host/assembly
        // failure cannot turn published capabilities into a provisional refusal.
        if (admitted && !live) publishContribution?.(admitted)
      }
      const registration = (component: Component<ComponentContribution>): ComponentRegistration => {
        const pkg = plan.get(component.id)!.record.selection!.package
        const source = this.#types.find(type => type.package.id === pkg.id && type.package.revision === pkg.revision)
        return {component, targets: componentCapabilities(pkg, component.id),
          ...(source?.contributes ? {contributes: contributionNames(source.contributes, component.id)} : {})}
      }
      const selected = (stores: boolean): readonly ComponentAdmission[] => {
        const needed = new Set<string>()
        const visit = (id: string) => {
          if (needed.has(id)) return
          needed.add(id)
          for (const dependency of Object.values(plan.get(id)?.record.selection?.dependencies ?? {})) visit(dependency)
        }
        for (const [id, entry] of plan) if (entry.available && storage(id) === stores
          && (entry.record.selection?.package.execution === 'host-module-v1'
            || this.#types.some(type => type.package.id === entry.record.selection?.package.id))) visit(id)
        return [...plan].filter(([id]) => needed.has(id) && !activated.has(id)).map(([id, entry]) => {
          const pkg = entry.record.selection!.package
          const source = this.#types.find(type => type.package.id === pkg.id && type.package.revision === pkg.revision)
          return {id, dependencies: Object.values(entry.record.selection!.dependencies), targets: componentCapabilities(pkg, id),
            ...(source?.contributes ? {contributes: contributionNames(source.contributes, id)} : {}),
            registration: construct(id).then(registration, error => {failed(id, error); return undefined})}
        })
      }
      const shared = (item: ComponentRegistration): ComponentAdmission => ({id: item.component.id,
        dependencies: item.component.dependencies.map(dependency => dependency.id), targets: item.targets,
        ...(item.contributes ? {contributes: item.contributes} : {}), registration: Promise.resolve(item)})
      const activateAll = (registrations: readonly ComponentAdmission[]) => {
        const pending = new Map(registrations.filter(item => !activated.has(item.id)).map(item => [item.id, item]))
        const ordered: ComponentAdmission[] = [], visited = new Set<string>()
        const visit = (id: string) => {
          if (visited.has(id) || !pending.has(id)) return
          visited.add(id)
          for (const dependency of pending.get(id)!.dependencies) visit(dependency)
          ordered.push(pending.get(id)!)
        }
        for (const id of pending.keys()) visit(id)
        const admitted = new Map<string, Promise<void>>()
        const names = new Map<string, Map<string, Promise<void>>>(), prefixes = new Map<string, Map<string, Promise<void>>>()
        let undeclared: Promise<void> | undefined
        const warm = (item: ComponentAdmission) => {
          // Shared host extensions may supply the same mutable factory inputs.
          // Keep their existing publication boundary; machine-owned instances
          // acquire independently after their dependencies are admitted.
          // The existing scope owns and joins acquisition. Admission waits only
          // for declared dependencies and possible name conflicts below.
          void item.registration.then(registration => {
            if (!registration || !instances.has(item.id) || !available(item.id) || item.dependencies.some(id => !available(id))) return
            return scope.activate(registration.component)
          }).catch(() => {})
        }
        for (const item of pending.values()) if (!item.dependencies.some(id => pending.has(id))) warm(item)
        for (const item of ordered) {
          const declaration = item.contributes
          const roles = declaration ? {bindings: [...item.targets, ...connectionScopes(item.id).map(([id]) => id), ...declaration.models ?? []],
            channels: declaration.channels ?? [], drivers: declaration.drivers ?? [],
            providers: declaration.providers ?? [], environment: declaration.environment ?? []} : undefined
          const dependencies = new Set(item.dependencies.map(id => admitted.get(id)))
          if (undeclared) dependencies.add(undeclared)
          if (!roles) {
            for (const index of [names, prefixes]) for (const slots of index.values()) for (const previous of slots.values()) dependencies.add(previous)
          } else for (const [role, patterns] of Object.entries(roles)) for (const pattern of patterns) {
            if (pattern.endsWith('*')) {
              for (const index of [names, prefixes]) for (const [held, previous] of index.get(role) ?? [])
                if (overlappingContribution(pattern, held)) dependencies.add(previous)
            } else {
              const previous = names.get(role)?.get(pattern)
              if (previous) dependencies.add(previous)
              for (const [held, previous] of prefixes.get(role) ?? []) if (matchesContribution(held, pattern)) dependencies.add(previous)
            }
          }
          const opening = Promise.all(dependencies).then(async () => {
            attachment.signal.throwIfAborted()
            const registration = await item.registration
            attachment.signal.throwIfAborted()
            if (registration) {warm(item); await activate(registration)}
          })
          admitted.set(item.id, opening)
          // Keep only the latest admission for each declared name. Dense name
          // conflicts form chains, without retaining every predecessor pair.
          if (!roles) {names.clear(); prefixes.clear(); undeclared = opening}
          else for (const [role, patterns] of Object.entries(roles)) for (const pattern of patterns) {
            const index = pattern.endsWith('*') ? prefixes : names, slots = index.get(role) ?? new Map<string, Promise<void>>()
            slots.set(pattern, opening); index.set(role, slots)
          }
        }
        return admitted
      }
      await joinAdmissions(activateAll(selected(true)).values())
      await importCredentials(machine.state!, manager, secrets, [...this.#options?.credentials ?? [], ...await credentialCandidates(manager, this.#options?.credentialEnvironment ?? {})])
      plan = await manager.plan()
      for (const observation of observations) {
        const current = plan.get(observation.id)!
        observation.appliedVersion = current.record.version
        observation.revision = current.record.selection?.package.revision ?? null
      }
      const bindings: Binding[] = []
      const packages = new Map<string, PackageComponent>()
      const suppliedResources = (id: string): readonly Resource[] => {
        const supplied = contributions.find(item => item.registration.component.id === id), packaged = packages.get(id)
        const resources = supplied ? [...supplied.value.resources ?? [], ...supplied.attached?.value.resources ?? []]
          : packaged ? packageScope.get(packaged).resources ?? [] : []
        const models = held.catalog?.resources().filter(resource => resource.component === id) ?? []
        // The same ASR owner occurs in the package contribution and catalog.
        // Deduplicate that actual object, not distinct owners claiming one ID.
        return [...resources, ...models.filter(resource => !resources.includes(resource))]
      }
      const resourceObservers = (id: string) => {
        const supplied = contributions.find(item => item.registration.component.id === id), packaged = packages.get(id)
        return [supplied?.value.refreshResources, supplied?.attached?.value.refreshResources,
          packaged ? packageScope.get(packaged).refreshResources : undefined].filter((value): value is NonNullable<ComponentContribution['refreshResources']> => !!value)
      }
      const resourceObservations = (id: string): readonly ResourceObservation[] => {
        const supplied = contributions.find(item => item.registration.component.id === id)
        return [supplied?.value.resourceObservation, supplied?.attached?.value.resourceObservation]
          .filter((value): value is ResourceObservation => !!value)
      }
      const environment = new Map(contributions.flatMap(({value}) => Object.entries(value.environment ?? {})))
      const held: Attachment = {secrets, manager, authority, scope, retainedBindings: new Map(),
        channels: [new MachineConfiguration(machine, manager, this.#clock, configuration.limits, configuration.models, configuration.capabilities)], views: [], providers: [],
        unavailable: [], environment,
        resident: () => [...contributions.map(item => item.registration.component.id), ...packages.keys()]
          .some(id => suppliedResources(id).some(resource => resource.resident)),
        activate: async (ids, signal) => {
          signal.throwIfAborted()
          if (this.#closing || this.#attachments.get(machine) !== attachment || !machine.available) throw new Error('Machine components are closing')
          const current = await authority.read(), next = await manager.plan()
          const needed = new Set<string>()
          const visit = (id: string) => {
            if (needed.has(id)) return
            needed.add(id)
            const entry = next.get(id), previous = observations.find(item => item.id === id)
            if (!entry?.available || !entry.record.selection) throw new Error('Selected component is unavailable: ' + id)
            if (previous) {
              if (previous.appliedVersion !== entry.record.version || previous.status !== 'ready')
                throw new Error('An existing component changed; reopen before applying this selection: ' + id)
              return
            }
            for (const dependency of Object.values(entry.record.selection.dependencies)) visit(dependency)
          }
          ids.forEach(visit)
          plan = next; grants = current.permissions
          const fresh = [...needed].filter(id => !observations.some(item => item.id === id))
          for (const id of fresh) {
            const entry = plan.get(id)!
            observations.push({id, revision: entry.record.selection!.package.revision,
              appliedVersion: entry.record.version, status: 'pending'})
          }
          const before = contributions.length
          let published = false
          try {
            const constructed = await Promise.allSettled(fresh.map(construct))
            const refused = constructed.find(result => result.status === 'rejected')
            if (refused?.status === 'rejected') throw refused.reason
            for (const item of scope.inspect().filter(item => fresh.includes(item.id))) await activate(registration(instances.get(item.id)!), true)
            signal.throwIfAborted()
            const added = contributions.slice(before)
            for (const id of fresh) if (observations.find(item => item.id === id)?.status === 'failed')
              throw new Error(observations.find(item => item.id === id)!.reason)
            const channels = added.flatMap(item => [...item.value.channels ?? [], ...item.attached?.value.channels ?? []])
            const borrowed = channels.map(channel => new BorrowedChannel(channel))
            for (const channel of borrowed) attachment.acquire(channel, this.#log.with({machineId: machine.id}))
            signal.throwIfAborted()
            if (this.#closing || this.#attachments.get(machine) !== attachment || !machine.available) throw new Error('Machine components are closing')
            machine.supply(added.flatMap(item => [...item.value.bindings ?? [], ...item.attached?.value.bindings ?? [], ...item.scoped]))
            published = true
            held.channels.push(...borrowed)
            for (const id of fresh) {
              const observation = observations.find(item => item.id === id)!, supplied = added.find(item => item.registration.component.id === id)!
              observation.status = 'ready'
              observation.capabilities = [...supplied.value.bindings ?? [], ...supplied.attached?.value.bindings ?? [], ...supplied.scoped].map(binding => binding.id)
            }
            await machine.prepareRequestedInstallations()
          } catch (error) {
            // Before publication, this batch owns only provisional names and
            // its fresh dependency closure. Existing suppliers remain borrowed.
            if (!published) {
              const discarded = contributions.splice(before)
              for (const item of discarded) {
                for (const binding of [...item.value.bindings ?? [], ...item.attached?.value.bindings ?? [], ...item.scoped]) bindingNames.delete(binding.id)
                for (const channel of [...item.value.channels ?? [], ...item.attached?.value.channels ?? []]) channelNames.delete(channel.name)
              }
              const errors: unknown[] = [error]
              const owned = scope.inspect().filter(item => fresh.includes(item.id)).map(item => item.id)
              for (const id of fresh) failed(id, error)
              for (const id of [...instances.keys()].filter(id => fresh.includes(id)).reverse()) {
                try {await discarded.find(item => item.registration.component.id === id)?.attached?.close?.()}
                catch (cleanup) {errors.push(cleanup); failed(id, cleanup)}
                const component = instances.get(id)
                if (component) try {if (owned.includes(id)) await scope.reject(component); else await component.close()}
                catch (cleanup) {errors.push(cleanup); failed(id, cleanup)}
              }
              if (errors.length > 1) throw new AggregateError(errors, 'Live component admission failed and cleanup is unconfirmed')
            }
            throw error
          }
        },
        models: () => Object.freeze([...contributions.flatMap(item => item.models), ...[...packages]
          .filter(([id]) => observations.find(item => item.id === id)?.status === 'ready')
          .flatMap(([, component]) => packageScope.get(component).models)]),
        refreshResources: async (id, signal) => {
          const readers = observations.find(item => item.id === id)?.status === 'ready' ? resourceObservers(id) : []
          if (!readers.length) throw new Error('This installed component has no available resource refresh operation')
          for (const read of readers) {signal.throwIfAborted(); await read(signal)}
        },
        observations: async (signal, includeDetails = true) => Promise.all(observations.map(async observation => {
          signal.throwIfAborted()
          if (observation.status !== 'ready') return {...observation}
          const supplied = contributions.find(item => item.registration.component.id === observation.id), packaged = packages.get(observation.id)
          const readers = includeDetails ? [supplied?.value.observe, supplied?.attached?.value.observe,
            packaged ? packageScope.get(packaged).observe : undefined].filter(reader => reader !== undefined) : []
          const details: NonNullable<ComponentObservation['details']> = await Promise.all(readers.map(async read => {
            try {
              const value = immutable(await read(signal))
              if (Buffer.byteLength(encode(value)) > 16 * 1024) throw new Error('Observation exceeds its allowance')
              signal.throwIfAborted()
              return {status: 'observed' as const, value}
            } catch {
              signal.throwIfAborted()
              return {status: 'unavailable' as const}
            }
          }))
          const publicObservation = {...observation, ...(readers.length ? {details} : {})}
          try {
            const resources = suppliedResources(observation.id)
            return {...publicObservation, resources: describeResources(observation.id, resources), refreshableResources: !!resourceObservers(observation.id).length,
              resourceObservations: resourceObservations(observation.id),
              providers: [...new Set([...observation.providers ?? [], ...resources.filter(isModelOperationResource).map(resource => resource.component)])]}
          } catch (error) {
            return {...publicObservation, resourceError: error instanceof Error ? error.message : 'Supplied resources could not be described'}
          }
        }))}
      attachment.capture(held)
      if (account) held.channels.push(account)
      else {
        const read = async () => ({contract: 'berry-cloud-account-v1', phase: 'unavailable', message: accountFailure ?? 'Account unavailable', busy: false})
        held.channels.push({name: 'account', read, send: async () => {throw new Error(accountFailure)}, subscribe: async function* () {yield await read()}})
      }
      const add = (items: readonly Binding[]) => bindings.push(...items.filter(item => wants([item.id])))
      add(stateTools(machine.state!, 'user'))
      const contextAccess = {atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)}
      add([contextTool(contextAccess)])
      const machineSources: Parameters<typeof machineTool>[1] = {host: {platform: process.platform, architecture: process.arch, mode: this.#options?.hostedAccount ? 'hosted' : 'local'},
        environment: held.environment, components: () => manager.list(), observations: held.observations,
        ...(configured ? {configured: () => configured.entries()} : {}),
        harnesses: signal => held.harnesses?.snapshot(signal) ?? Promise.resolve(undefined), now: () => this.#clock.now()}
      // A new internal reader must be discoverable for ordinary permission
      // selection on older machines. Availability does not grant invocation.
      bindings.push(machineTool(machine, machineSources))
      bindings.push(userProfileTool(account ? signal => account.userProfile(signal) : async () => ({})))
      add([{id: "machine.secret.list", version: secrets.version, tool: secrets.tool}])
      const captured = this.#renderers.includes(jsonRenderer) ? readCapturedCatalogs().map(catalog =>
        this.#renderers.map(renderer => renderer === jsonRenderer ? createJsonRenderer(catalog) : renderer)) : []
      const ui = new UIHost(machine, this.#clock, this.#renderers, captured)
      const expectedUI = new Set(machine.installations.flatMap(item => item.installation.bindings).map(address))
      for (const binding of ui.retainedBindings) {
        const key = address(targetOf(binding))
        if (expectedUI.has(key)) held.retainedBindings.set(key, binding)
      }
      attachment.own(ui)
      // The live UI owner publishes its current catalog, including operations
      // introduced after this machine's retained initialization.
      bindings.push(...ui.bindings)
      held.channels.push(ui.resource)
      add(sessionTools(machine, ui?.sessionScope))
      publishContribution = ({registration, value, attached, scoped, models}) => {
        attachment.signal.throwIfAborted()
        const keep = (items: readonly Binding[]) => items.filter(item => !connectionScopes(registration.component.id).length || wants([item.id]))
        const added = new Bindings([...keep(value.bindings ?? []), ...keep(attached?.value.bindings ?? []), ...scoped]).implementations
        const retained = new Map<string, Binding>()
        if (attached) {
          const names = new Set(attached.value.bindings.map(binding => binding.id))
          for (const target of machine.installations.flatMap(item => item.installation.bindings).filter(target => names.has(target.id))) {
            const binding = attached.value.bindingFor?.(target)
            if (binding) {
              if (address(targetOf(binding)) !== address(target)) throw new Error('Bound component changed an accepted Target')
              retained.set(address(target), new Bindings([binding]).implementations[0]!)
            }
          }
        }
        bindings.push(...added)
        for (const [key, binding] of retained) held.retainedBindings.set(key, binding)
        for (const resource of value.channels ?? []) {
          if (!this.#shared.has(resource)) this.#shared.set(resource, new BorrowedChannel(resource))
          held.channels.push(this.#shared.get(resource)!)
        }
        held.channels.push(...(attached?.value.channels ?? []).map(channel => new BorrowedChannel(channel)))
        held.providers = [...held.providers, ...value.providers ?? []]
        for (const [name, text] of Object.entries(value.environment ?? {})) environment.set(name, text)
        const viewIds = new Set<string>()
        for (const view of value.views ?? []) {
          const available = /^[a-zA-Z0-9._-]{1,128}$/.test(view.id) && !!view.title && view.title.length <= 256 && !viewIds.has(view.id)
            && /^[a-zA-Z0-9._:/-]{1,128}$/.test(view.profile) && [...value.channels ?? [], ...attached?.value.channels ?? []].some(resource => resource.name === view.resource)
          viewIds.add(view.id)
          held.views.push({...view, owner: registration.component.id, revision: plan.get(registration.component.id)!.record.selection!.package.revision,
            available, ...(!available ? {reason: 'Invalid view declaration or unavailable owned resource'} : {})})
        }
        const observation = observations.find(item => item.id === registration.component.id)!
        observation.status = 'ready'
        observation.capabilities = [...new Set([...value.bindings ?? [], ...attached?.value.bindings ?? [], ...scoped].map(binding => binding.id)
          .concat(models.map(resource => resource.id), (value.drivers ?? []).flatMap(driver => driver.definition ? [driver.definition.name] : [])))]
        observation.providers = (value.providers ?? []).map(provider => provider.id)
        supplied?.(Object.freeze([...bindings]))
      }
      for (const contribution of contributions) publishContribution(contribution)
      supplied?.(Object.freeze([...bindings]))
      // Account, configuration, retained UI and original History observations
      // now have their actual owners. Publishing read access does not activate
      // optional implementations or admit any execution against missing Tools.
      await restored?.()
      attachment.signal.throwIfAborted()
      const registrations = [...selected(false), ...this.#registered.map(shared)]
      for (const [id, entry] of plan) if (entry.available && !entry.record.selection?.package.release && !registrations.some(item => item.id === id) && !activated.has(id))
        failed(id, new Error('No implementation is registered for this component installation'))
      const admissions = activateAll(registrations)
      const openHosting = async () => {
        // Driver sets are captured in accepted Tool identities. Wait for their
        // declared suppliers, while unrelated components keep loading.
        await joinAdmissions(registrations.filter(item => !item.contributes || item.contributes.drivers?.length)
          .flatMap(item => admissions.get(item.id) ?? []))
        attachment.signal.throwIfAborted()
        const drivers = contributions.flatMap(({value}) => value.drivers ?? [])
        if (!wants(hostingNames) && !drivers.length && ![...plan.values()].some(item => item.record.selection?.package.release && !item.record.selection.package.execution)) return
        const opened = new Hosting(machine, this.#clock,
          [new HttpServiceDriver(machine, this.#clock), ...drivers], grants, ui?.sessionScope,
          owner => available(owner.id) && plan.get(owner.id)?.record.version === owner.version, this.#log)
        hosting = opened
        attachment.own(opened)
        held.services = opened.services
        held.schedules = opened.schedules
        for (const [key, binding] of await retainDelegatedBindings(machine, grants, opened.delegated, value => opened.grantsOf(machine, value)))
          held.retainedBindings.set(key, binding)
        attachment.signal.throwIfAborted()
        // The installed owner publishes its current catalog. A retained initial
        // capability list must not hide new operations; the saved ceiling still
        // controls their use.
        bindings.push(...opened.bindings)
        held.channels.push(opened.resource, opened.scheduleResource)
        supplied?.(Object.freeze([...bindings]))
      }
      await joinAdmissions([...admissions.values(), openHosting()])
      const drivers = contributions.flatMap(({value}) => value.drivers ?? [])
      if (hosting) {
        const audio = contributions.flatMap(({value}) => value.resources ?? []).filter((resource): resource is RealtimeAudioResource => resource instanceof RealtimeAudioResource)
        held.audio = audioAttachments(machine, audio)
        if (audio.length) held.channels.push(new RealtimeAudioChannel(hosting.services, audio, this.#clock, machine))
      }
      if (wants(communicationNames)) {
        const communication = new Communication(machine, this.#clock, grants, configured,
          () => contributions.flatMap(({attached}) => attached?.value.history ? [attached.value.history] : []))
        attachment.own(communication.observations)
        attachment.own(communication.history)
        for (const [key, binding] of await retainDelegatedBindings(machine, grants, values => communication.delegated(values)))
          held.retainedBindings.set(key, binding)
        bindings.push(...communication.bindings); held.channels.push(communication.resource)
      }
      if (wants(["machine.notification.publish"])) {
        const notifications = new Notifications(machine, this.#clock)
        add([notifications.binding]); held.channels.push(notifications.resource)
      }
      for (const [id, entry] of plan) {
        if (!entry.available || !entry.record.selection?.package.release || entry.record.selection.package.execution) continue
        packages.set(id, new PackageComponent(new ComponentAccess(machine, this.#clock, id, grants), entry.record, this.#profiles, uses => secrets.scoped(uses), this.#clock, hosting?.services))
      }
      const packageScope = new ComponentScope([...packages.values()], this.#log.with({machineId: machine.id}), attachment.signal)
      attachment.own(packageScope)
      for (const [id, component] of packages) {
        const entry = plan.get(id)!
        if (!entry.available || !entry.record.selection?.package.release || entry.record.selection.package.execution) continue
        try {
          for (const dependency of Object.values(entry.record.selection.dependencies)) if (!available(dependency)) throw new Error('Required component activation failed: ' + dependency)
          const value = await packageScope.activate(component)
          const admitted = new Bindings(value.bindings).implementations
          describeResources(id, value.resources ?? [])
          const modelNames = value.models.map(resource => resource.id)
          const names = [...admitted.map(binding => binding.id), ...modelNames]
          if (new Set(names).size !== names.length || names.some(name => name.startsWith('machine.') || bindingNames.has(name) || bindings.some(current => current.id === name))
            || value.channels?.some(resource => channelNames.has(resource.name))) throw new Error('Packaged component conflicts with an existing contribution')
          // Installed capabilities serve future preparation; existing agents
          // and calls keep their own grants.
          bindings.push(...admitted)
          for (const name of names) bindingNames.add(name)
          held.channels.push(...(value.channels ?? []).map(channel => new BorrowedChannel(channel)))
          for (const resource of value.channels ?? []) channelNames.add(resource.name)
          held.views.push(...component.views.map(view => ({...view, owner: id, revision: entry.record.selection!.package.revision, available: true})))
          const observation = observations.find(item => item.id === id)!
          observation.status = 'ready'; observation.capabilities = names
        } catch (error) {
          failed(id, error)
          try {await packageScope.reject(component)} catch {failed(id, new Error('Packaged component admission failed and cleanup is unconfirmed'))}
        }
      }
      for (const [id, entry] of plan) if (!available(id)) {
        const pkg = entry.record.selection?.package
        const declaration = pkg ?? this.#packages.find(item => item.id === id)
        if (declaration) held.unavailable.push(...componentCapabilities(declaration, id))
      }
      if (!drivers.some(driver => driver.definition?.name === 'machine.service.start')) held.unavailable.push('machine.service.start')
      // All declared drivers/services now exist. Begin their acquisition under
      // the attachment without making machine restoration wait for remote IO.
      // A consumer joins only its granted supplier's catalog readiness.
      const componentChannels = new Set(contributions.flatMap(item => [...item.value.channels ?? [], ...item.attached?.value.channels ?? []]).map(channel => channel.name))
      for (const [id, component] of packages) if (available(id)) for (const channel of packageScope.get(component).channels ?? []) componentChannels.add(channel.name)
      for (const channel of held.channels) if (componentChannels.has(channel.name) && channel instanceof BorrowedChannel)
        attachment.acquire(channel, this.#log.with({machineId: machine.id}))
      attachment.signal.throwIfAborted()
      supplied?.(Object.freeze([...bindings]))
      return bindings
    }
  }

  validate(_capabilities: readonly string[], entry: string | undefined): void {
    // Availability is checked against the restored machine's installed packages
    // in assembly preparation, never against an empty distribution catalog.
    if (entry !== undefined && !this.#registered.some(item => item.steps?.includes(entry))) throw new Error('Assembly entry must name an installation or configured step')
  }
  #attached(machine: Machine): Attachment {
    const held = this.#attachments.get(machine)?.current
    if (!held || this.#closing) throw new Error('Machine components are unavailable')
    return held
  }
  activeProviders(machine: Machine) {return this.#attached(machine).providers}
  admittedModels(machine: Machine) {return this.#attached(machine).models()}
  audioAttachments(machine: Machine) {return this.#attached(machine).audio}
  observeModels(machine: Machine, catalog: ModelCatalog): void {
    const held = this.#attached(machine)
    if (held.catalog) throw new Error('The admitted model catalog is already attached')
    held.catalog = catalog
  }
  unavailable(machine: Machine) {return this.#attached(machine).unavailable}
  environment(machine: Machine) {return this.#attached(machine).environment}
  async permissions(machine: Machine) {return (await this.#attached(machine).authority.read()).permissions}
  activate(machine: Machine, ids: readonly string[], signal: AbortSignal): Promise<void> {
    const held = this.#attachments.get(machine)
    if (!held || this.#closing) return Promise.reject(new Error('Machine components are unavailable'))
    return held.activate(ids, signal)
  }
  bindingsFor(machine: Machine, bindings: readonly Binding[], expected: readonly Target[]): readonly Binding[] {
    const targets = new Map(expected.map(target => [target.id, target]))
    const retained = this.#attached(machine).retainedBindings
    return bindings.map(binding => {
      const target = targets.get(binding.id)
      return target ? retained.get(address(target)) ?? binding : binding
    })
  }
  async release(machine: Machine): Promise<void> {
    const held = this.#attachments.get(machine)
    if (!held) return
    await held.close()
    if (this.#attachments.get(machine) === held) this.#attachments.delete(machine)
  }
  residency(machine: Machine): Readonly<{busy: boolean; wakeAt?: number}> {
    const attachment = this.#attachments.get(machine), held = attachment?.current
    if (attachment?.status !== 'ready' || !held) return {busy: true}
    const schedules = held.schedules?.residency
    return {busy: !!held.services?.resident || !!schedules?.busy || held.resident(),
      ...(schedules?.wakeAt === undefined ? {} : {wakeAt: schedules.wakeAt})}
  }
  hostedAccount(machine: Machine): HostedAccount | undefined {
    return this.#attached(machine).channels.find((channel): channel is CloudAccount => channel instanceof CloudAccount)?.hostedAccount
  }
  channels(machine: Machine): readonly HostChannel[] {
    const held = this.#attached(machine)
    if (this.#options && !this.#options.sandbox && !this.#options.hostedAccount && !held.channels.some(channel => channel.name === 'harnesses')) {
      const discovery = new HarnessDiscovery(machine, held.manager, held.authority, this.#clock, this.#workspace!.root, this.#context!.environment,
        undefined, (ids, signal) => this.activate(machine, ids, signal))
      held.harnesses = discovery
      held.channels.push(discovery); this.#attachments.get(machine)!.own(discovery)
    }
    held.administration ??= [new ComponentAdministration(held.manager, machine, this.#clock, this.#profiles, async (signal, refresh) => {
      signal.throwIfAborted()
      if (refresh !== undefined) await held.refreshResources(refresh, signal)
      return {bindings: await held.observations(signal), views: held.views, services: held.services ? await held.services.list() : []}
    }), new SecretAdministration(held.secrets, this.#clock)]
    return [...held.administration, ...held.channels]
  }
  async inspect(signal = new AbortController().signal) {
    return {host: [...this.#host?.inspect() ?? [], ...[...this.#attachments.values()].flatMap(held => held.scope?.inspect() ?? [])].filter(item => item.status !== 'configured'),
      machines: await Promise.all([...this.#attachments].map(async ([machine, held]) => ({machine: machine.id, status: held.status,
        installations: await held.current?.observations(signal) ?? []})))}
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      const results = await Promise.allSettled([...this.#attachments.keys()].map(machine => this.release(machine)))
      for (const owner of [this.#host, this.#code, this.#workspace]) try {await owner?.close()} catch (reason) {results.push({status: 'rejected', reason})}
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Host component cleanup is unconfirmed')
    })()
  }
}
