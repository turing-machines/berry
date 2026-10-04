import type {Binding} from '../machine/control/step.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {Machine} from '../machine/machine.ts'
import {ComponentScope, type Component, type ComponentInstance} from '../machine/component.ts'
import {ComponentManager, type ComponentPackage, type ComponentPlan, type ComponentObservation} from '../machine/components.ts'
import {MachinePermissions, type PermissionSelection} from '../machine/permissions.ts'
import type {SandboxConfiguration} from '../components/sandbox/contract.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {Secrets, type SecretKeyProtection} from '../machine/secrets.ts'
import {secretNamespace, migrateSecretReferences, migrateSecretNames} from './secret-migrations.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {existsSync, realpathSync, statSync} from 'node:fs'
import {resolve, dirname, basename, relative, sep} from 'node:path'
import {workspaceBuildInput} from './build.ts'
import {HttpServiceDriver} from './http-service.ts'
import {htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer, type UIRenderer} from './ui-renderers.ts'
import {UIHost} from './ui-host.ts'
import {Hosting} from './hosting.ts'
import {Communication, type ConfiguredExecutions} from './communication.ts'
import {Notifications} from './notifications.ts'
import {instanceTools} from './instance.ts'
import {stateTools} from '../machine/state.ts'
import {contextTool} from './context.ts'
import {migrateComponentSelections} from './component-migrations.ts'
import {importCredentials, credentialCandidates, type CredentialImport} from './credential-import.ts'
import {ComponentAdministration} from './component-resource.ts'
import {SecretAdministration} from './secret-resource.ts'
import {MachineConfiguration} from './configuration.ts'
import {ComponentModule, type ComponentConstructor} from '../components/module.ts'
import {PackageComponent} from '../components/package.ts'
import type {ComponentProfile} from '../components/profile.ts'
import type {Services} from '../machine/services.ts'
import type {ComponentHost, ComponentType} from '../components/host.ts'
import type {InstalledComponentView} from '../machine/ui/components.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import type {MachineComponents} from './component-bindings.ts'
import type {BoundComponent, ComponentContribution} from '../components/contracts.ts'
import {ComponentAccess} from './component-access.ts'
import {distribution, defaultConfiguration, type HostConfiguration} from './distribution.ts'
import {readConnectionAccess, type ConnectionAccess} from './connection-access.ts'
import type {Resource} from '../server/resource.ts'
import {WordCount} from '../bundles/text/word-count.ts'
import {definition as reportDefinition, report} from '../bundles/text/report.ts'

export type HostOptions = Readonly<{workspace: string; environment: Readonly<Record<string, string>>; state: string;
  keyProtection?: SecretKeyProtection; sandbox?: SandboxConfiguration; dockerEnvironment?: Readonly<Record<string, string>>;
  access?: ConnectionAccess; credentialEnvironment?: Readonly<Record<string, string>>; credentials?: readonly CredentialImport[]; browserEndpoint?: string}>
export type ComponentRegistration = Readonly<{targets: readonly string[]; component: Component<ComponentContribution>;
  revision?: string; providers?: readonly ModelProvider[]; steps?: readonly string[]}>

const uiNames = ['show_ui', 'unpublish_ui', 'update_ui', 'send_instance_input', 'ui_action', 'request_user_input', 'submit_user_input']
const instanceNames = ['get_instance_context', 'get_instance_state', 'set_instance_state']
const hostingNames = ['serve', 'start_service', 'connect_service', 'write_service', 'inspect_services', 'stop_service', 'create_schedule', 'inspect_schedules', 'pause_schedule', 'authorize_schedule']
const communicationNames = ['list_executions', 'inspect_execution', 'start_execution', 'send_message', 'subscribe_execution', 'unsubscribe_execution']
const internalNames = [...uiNames, ...instanceNames, ...hostingNames, ...communicationNames, 'notify', 'get_state', 'set_state', 'get_context', 'list_secrets', 'word-count', 'text-report']

function physicalPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(physicalPath(dirname(path)), basename(path))
}

// The only forwarding view prevents a borrowing machine's HTTP host from closing
// shared hardware. Resource operations themselves remain owned by the component.
class BorrowedResource implements Resource {
  readonly name: string
  readonly #resource: Resource
  #opening: Promise<void> | undefined
  readonly stream?: NonNullable<Resource['stream']>
  constructor(resource: Resource) {
    this.#resource = resource; this.name = resource.name
    if (resource.stream) this.stream = resource.stream.bind(resource)
  }
  open(): Promise<void> {return this.#opening ??= Promise.resolve().then(() => this.#resource.open?.())}
  read(signal: AbortSignal) {return this.#resource.read(signal)}
  send(value: Parameters<Resource['send']>[0], signal: AbortSignal) {return this.#resource.send(value, signal)}
  subscribe(signal: AbortSignal) {return this.#resource.subscribe(signal)}
}

type Attachment = {
  secrets: Secrets; manager: ComponentManager; resources: Resource[]; owners: {close(): Promise<void>}[];
  authority: MachinePermissions; permissions: PermissionSelection;
  providers: readonly ModelProvider[]; unavailable: string[];
  environment: ReadonlyMap<string, string>;
  observations: ComponentObservation[]
  services?: Services
  scope: ComponentScope
  views: InstalledComponentView[]
}

// Host assembly connects machine modules and installed capabilities. It never
// turns application execution, UI or language helpers into component packages.
export class HostComponents implements MachineComponents {
  readonly managed = true
  readonly providers: readonly ModelProvider[]
  readonly #options: HostOptions | undefined
  readonly #renderers: readonly UIRenderer[]
  readonly #access: ConnectionAccess
  readonly #clock = new SystemClock()
  readonly #extensions: readonly ComponentRegistration[]
  readonly #profiles: readonly ComponentProfile[]
  readonly #shared = new Map<Resource, BorrowedResource>()
  readonly #attachments = new Map<Machine, Attachment>()
  #registered: readonly ComponentRegistration[] = []
  #packages: readonly ComponentPackage[] = []
  #host: ComponentScope | undefined
  #workspace: Workspace | undefined
  #code: JavaScript | undefined
  #context: ComponentHost | undefined
  readonly #types: readonly ComponentType[]
  readonly #configuration: HostConfiguration
  #opening: Promise<this> | undefined
  #closing: Promise<void> | undefined

  constructor(options?: HostOptions, renderers: readonly UIRenderer[] = [htmlRenderer, a2uiRenderer, mcpAppRenderer, jsonRenderer],
    configuration: HostConfiguration = {packages: defaultConfiguration.packages}, registrations: readonly ComponentRegistration[] = [], profiles: readonly ComponentProfile[] = distribution.profiles, types: readonly ComponentType[] = []) {
    this.#configuration = configuration
    this.#options = options; this.#renderers = renderers
    this.#access = readConnectionAccess(options?.access ?? {})
    this.#extensions = Object.freeze([...registrations])
    this.#profiles = Object.freeze([...profiles])
    if (profiles.some(profile => !profile.id) || new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Component profile IDs must be unique')
    this.#types = Object.freeze([...distribution.types, ...types])
    this.providers = Object.freeze([...distribution.providers, ...types.flatMap(type => type.providers ?? []), ...registrations.flatMap(item => item.providers ?? [])])
  }

  #scoped(id: string) {return Object.entries(this.#access).filter(([, scope]) => scope.component === id)}

  open(): Promise<this> {
    if (this.#closing) return Promise.reject(new Error('Host components are closing'))
    return this.#opening ??= (async () => {
      try {
        const options = this.#options
        const statePath = options ? physicalPath(resolve(options.state)) : undefined
        if (options) {
          const workspace = this.#workspace = new Workspace(options.workspace, options.sandbox?.workspaceMB)
          const state = relative(workspace.root, statePath!)
          if (!state || state !== '..' && !state.startsWith('..' + sep)) throw new Error('Machine state must be outside the workspace')
          if (options.sandbox?.workspaceMB !== undefined) {
            let parent = statePath!
            while (!existsSync(parent)) parent = dirname(parent)
            if (statSync(parent).dev === statSync(workspace.root).dev) throw new Error('Machine state must be outside the bounded workspace filesystem so disk exhaustion cannot block History')
          }
        }
        this.#code = new JavaScript()
        this.#context = {clock: this.#clock, environment: options?.environment ?? {},
          ...(this.#workspace ? {workspace: this.#workspace} : {}),
          ...(statePath ? {state: statePath} : {}), ...(options?.sandbox ? {sandbox: options.sandbox} : {}),
          ...(options?.dockerEnvironment ? {dockerEnvironment: options.dockerEnvironment} : {}),
          ...(options?.browserEndpoint ? {browserEndpoint: options.browserEndpoint} : {})}
        this.#registered = this.#extensions
        this.#packages = [...this.#types.map(type => type.package), ...this.#extensions.map(item => ({id: item.component.id,
          revision: item.revision ?? '1', dependencies: item.component.dependencies.map(dependency => dependency.id), capabilities: item.targets}))]
          .map(pkg => ({...pkg, capabilities: [...pkg.capabilities, ...this.#scoped(pkg.id).map(([id]) => id)]}))
        const offered = new Set(internalNames)
        for (const item of this.#packages) for (const name of item.capabilities.filter(name => !this.#access[name])) {
          if (internalNames.includes(name)) throw new Error('Reserved machine contribution: ' + name)
          offered.add(name)
        }
        for (const [name, scope] of Object.entries(this.#access)) {
          if (offered.has(name)) throw new Error('Scoped capability shadows an existing contribution: ' + name)
          if (!this.#packages.some(item => item.id === scope.component)) throw new Error('Connection access names an unavailable component: ' + scope.component)
        }
        if (new Set(this.#packages.map(item => item.id)).size !== this.#packages.length) throw new Error('Duplicate component package identity')
        this.#host = new ComponentScope(this.#registered.map(item => item.component))
        return this
      } catch (error) {
        await this.#code?.close()
        await this.#workspace?.close()
        throw error
      }
    })()
  }
  get code(): JavaScript {if (!this.#code) throw new Error('Host bootstrap is not open'); return this.#code}
  get files() {return this.#workspace ? workspaceBuildInput(this.#workspace) : undefined}

  async #construct(id: string, plan: ReadonlyMap<string, ComponentPlan>, instances: Map<string, Component<ComponentContribution>>, machine: Machine, grants: readonly string[], implementations: ReadonlyMap<string, ComponentConstructor>, secrets: Secrets): Promise<Component<ComponentContribution>> {
    if (instances.has(id)) return instances.get(id)!
    const entry = plan.get(id)
    if (!entry?.available || !entry.record.selection) throw new Error('Component dependency is unavailable: ' + id)
    const selected = entry.record.selection
    const Type = implementations.get(id) ?? this.#types.find(type => type.package.id === selected.package.id && type.package.revision === selected.package.revision)
    if (!Type) throw new Error('Shipped component implementation is unavailable: ' + selected.package.id)
    const dependencies = new Map<string, Component<ComponentContribution>>()
    for (const [role, dependency] of Object.entries(selected.dependencies)) dependencies.set(role, await this.#construct(dependency, plan, instances, machine, grants, implementations, secrets))
    const component = new Type({...this.#context!, ...(selected.package.contracts?.includes('secret-store-v1') && this.#options?.keyProtection ? {keyProtection: this.#options.keyProtection} : {}), secrets: secrets.consumer(entry.record), permissions: grants, access: new ComponentAccess(machine, this.#clock, id, grants)}, entry.record, dependencies)
    const expected = new Set(dependencies.values())
    if (component.id !== id || component.dependencies.length !== expected.size || component.dependencies.some(dependency => !expected.has(dependency as Component<ComponentContribution>))) {
      await component.close()
      throw new Error('Component constructor changed its installation identity or declared dependencies')
    }
    instances.set(id, component)
    return component
  }

  async bind(machine: Machine, grants: readonly string[], configured: ConfiguredExecutions, configuration = this.#configuration): Promise<readonly Binding[]> {
    const wants = (names: readonly string[]) => configuration.capabilities === undefined || names.some(name => configuration.capabilities!.includes(name))
    const connectionScopes = (id: string) => this.#scoped(id).filter(([name]) => wants([name]))
    await this.open()
    if (this.#closing) throw new Error('Host components are closing')
    if (this.#attachments.has(machine)) throw new Error('Machine components are already bound')
    const authority = new MachinePermissions(machine.state!)
    const permissions = await authority.initialize(grants)
    grants = permissions.permissions
    const manager = await new ComponentManager(machine.state!, this.#packages).open()
    const initialization = await machine.state!.get('machine.configuration', 'components')
    const selectedPreparations = new Set(machine.selections.map(selection => selection.preparation))
    await migrateComponentSelections(manager, this.#options?.sandbox !== undefined,
      machine.installations.filter(item => selectedPreparations.has(item.root)).flatMap(item => item.installation.bindings),
      !initialization.version)
    // Existing selections (including removals) do not require the original
    // distribution to keep advertising every initially available release.
    // Interrupted initialization is resumed from the manager's retained list.
    const previouslyConfigured = !!initialization.version || (await manager.list()).length > 0
    const initial = previouslyConfigured ? [] : configuration.packages
    await manager.initialize(initial.flatMap(request => {
      if (request.content) return []
      const at = request.package.lastIndexOf('@')
      const type = distribution.component(request.package)
      const pkg = type?.package ?? this.#packages.find(pkg => pkg.id === request.package.slice(0, at) && pkg.revision === request.package.slice(at + 1))
      if (!pkg) {
        if (distribution.manifest(request.package) || /^[./]/.test(request.package)) return []
        throw new Error('Configured component package is unavailable: ' + request.package)
      }
      return [{id: request.id ?? pkg.id, selection: {package: pkg.id, revision: pkg.revision, enabled: request.enabled ?? true,
        ...(request.config === undefined ? {} : {configuration: request.config}),
        ...(request.dependencies === undefined ? {} : {dependencies: request.dependencies}),
        ...(request.trusted === undefined ? {} : {trusted: request.trusted})}}]
    }))
    const secrets = new Secrets(machine.state!, await secretNamespace(machine.state!, manager, machine.id, this.#context?.state, previouslyConfigured))
    let plan = await manager.plan()
    const observations: ComponentObservation[] = [...plan].map(([id, entry]) => ({id, revision: entry.record.selection?.package.revision ?? null,
      appliedVersion: entry.record.version, status: entry.available ? 'pending' : 'unavailable', ...(entry.reason ? {reason: entry.reason} : {})}))
    const available = (id: string) => plan.get(id)?.available === true && observations.find(item => item.id === id)?.status !== 'failed'
    const failed = (id: string, error: unknown) => {
      const observation = observations.find(item => item.id === id)!
      observation.status = 'failed'; observation.reason = error instanceof Error ? error.message : 'Component activation failed'
    }
    const instances = new Map<string, Component<ComponentContribution>>()
    const modules: ComponentModule[] = [], implementations = new Map<string, ComponentConstructor>()
    const attachments: {close(): Promise<void>}[] = []
    const scope = new ComponentScope([])
    try {
      for (const [id, entry] of plan) if (entry.available && entry.record.selection?.package.execution === 'host-module-v1') {
        const module = new ComponentModule(new ComponentAccess(machine, this.#clock, id, grants).content, entry.record)
        modules.push(module)
        try {implementations.set(id, await module.open(new AbortController().signal))} catch (error) {failed(id, error)}
      }
      const storage = (id: string) => plan.get(id)?.record.selection?.package.contracts?.includes('secret-store-v1') === true
      const construct = async (stores: boolean) => {
        for (const [id, entry] of plan) if (entry.available && (implementations.has(id) || this.#types.some(type => type.package.id === entry.record.selection?.package.id)) && storage(id) === stores) {
          try {await this.#construct(id, plan, instances, machine, grants, implementations, secrets)} catch (error) {failed(id, error)}
        }
      }
      await construct(true)
      scope.add([...instances.values()])
      const contributions: {registration: ComponentRegistration; value: ComponentContribution; attached?: ComponentInstance<BoundComponent>; scoped: Binding[]}[] = []
      const resourceNames = new Set(['configuration', 'components', 'secrets', 'ui', 'services', 'schedules', 'notifications', 'observations'])
      const driverNames = new Set(['http']), providerNames = new Set<string>(), bindingNames = new Set(internalNames), environmentNames = new Set<string>()
      const activated = new Set<string>()
      const activate = async (registration: ComponentRegistration) => {
        if (activated.has(registration.component.id) || !available(registration.component.id)) return
        activated.add(registration.component.id)
        const owner = instances.has(registration.component.id) ? scope : this.#host!
        let release: (() => Promise<void>) | undefined
        try {
          for (const dependency of registration.component.dependencies) if (!available(dependency.id)) throw new Error('Required component activation failed: ' + dependency.id)
          if (!instances.has(registration.component.id) && plan.get(registration.component.id)?.record.selection?.configuration !== undefined)
            throw new Error('A shared host contribution has no installation configuration contract')
          const value = await owner.activate(registration.component)
          const attached = await value.bind?.(new ComponentAccess(machine, this.#clock, registration.component.id, grants))
          if (attached?.close) {
            let closing: Promise<void> | undefined
            release = () => closing ??= Promise.resolve().then(() => attached.close!())
            attachments.push({close: release})
          }
          const declared = [...value.bindings ?? [], ...attached?.value.bindings ?? []]
          if (declared.some(binding => !registration.targets.includes(binding.id))) throw new Error('Undeclared component contribution: ' + registration.component.id)
          const scoped = connectionScopes(registration.component.id).map(([id, view]) => {
            const scope = value.scope ?? attached?.value.scope
            if (!scope) throw new Error('Component does not provide connection scopes: ' + registration.component.id)
            const binding = scope(id, view.connections)
            if (binding.id !== id) throw new Error('Scoped contribution changed its declared identity')
            return binding
          })
          new Bindings([...declared, ...scoped])
          const names = [...declared, ...scoped].map(binding => binding.id)
          if (names.some(name => bindingNames.has(name))) throw new Error('Active capability name is already owned: ' + registration.component.id)
          if (Object.keys(value.environment ?? {}).some(name => environmentNames.has(name))) throw new Error('Active environment value is already owned: ' + registration.component.id)
          const resources = [...value.resources ?? [], ...attached?.value.resources ?? []].map(resource => resource.name)
          const drivers = (value.drivers ?? []).map(driver => driver.name)
          const providers = [...value.providers ?? [], ...registration.providers ?? []].map(provider => provider.id)
          for (const [names, used] of [[resources, resourceNames], [drivers, driverNames], [providers, providerNames]] as const)
            if (names.some(name => !name || used.has(name)) || new Set(names).size !== names.length) throw new Error('Duplicate or reserved component contribution: ' + registration.component.id)
          if (value.drivers?.some(driver => !/^[a-z][a-z0-9_-]{0,63}$/.test(driver.name) || !driver.version)) throw new Error('Invalid component service driver')
          if (value.secrets) {
            if (!storage(registration.component.id)) throw new Error('Secret storage requires the declared secret-store-v1 contract')
            secrets.admit(registration.component.id, plan.get(registration.component.id)!.record.selection!.package.presentation?.name ?? registration.component.id, value.secrets)
            if (registration.component.id === 'vault' && plan.get('vault')?.record.selection?.package.id === 'vault')
              try {await migrateSecretReferences(machine.state!, secrets)} catch { /* Keep the store available for recovery observations. */ }
          } else if (storage(registration.component.id)) throw new Error('The secret storage component did not provide its family contract')
          for (const [names, used] of [[resources, resourceNames], [drivers, driverNames], [providers, providerNames]] as const) for (const name of names) used.add(name)
          for (const name of names) bindingNames.add(name)
          for (const name of Object.keys(value.environment ?? {})) environmentNames.add(name)
          contributions.push({registration, value, ...(attached ? {attached} : {}), scoped})
        } catch (error) {
          secrets.withdraw(registration.component.id)
          failed(registration.component.id, error)
          try {await release?.(); if (instances.has(registration.component.id)) await owner.reject(registration.component)}
          catch (cleanup) {failed(registration.component.id, new AggregateError([error, cleanup], 'Component admission failed and cleanup is unconfirmed'))}
        }
      }
      const registration = (component: Component<ComponentContribution>): ComponentRegistration => ({component, targets: plan.get(component.id)!.record.selection!.package.capabilities})
      for (const item of scope.inspect()) await activate(registration(instances.get(item.id)!))
      try {await migrateSecretReferences(machine.state!, secrets)} catch { /* Recovery settings retain the unreadable store. */ }
      await importCredentials(machine.state!, manager, secrets, [...this.#options?.credentials ?? [], ...await credentialCandidates(manager, this.#options?.credentialEnvironment ?? {})])
      try {await migrateSecretNames(machine.state!, manager, secrets)} catch { /* Preserve original references when a proposed name is already reserved. */ }
      plan = await manager.plan()
      for (const observation of observations) {
        const current = plan.get(observation.id)!
        observation.appliedVersion = current.record.version
        observation.revision = current.record.selection?.package.revision ?? null
      }
      await construct(false)
      scope.add([...instances.values()])
      const registrations = [...scope.inspect().map(item => registration(instances.get(item.id)!)), ...this.#registered]
      for (const [id, entry] of plan) if (entry.available && !entry.record.selection?.package.release && !registrations.some(item => item.component.id === id))
        failed(id, new Error('No implementation is registered for this component installation'))
      for (const item of registrations) await activate(item)
      const bindings: Binding[] = []
      const held: Attachment = {secrets, manager, authority, permissions, scope, resources: [], views: [], owners: [...modules, secrets, scope, ...attachments], providers: contributions.flatMap(({registration, value}) => [...value.providers ?? [], ...registration.providers ?? []]),
        unavailable: [], environment: new Map(contributions.flatMap(({value}) => Object.entries(value.environment ?? {}))), observations}
      this.#attachments.set(machine, held)
      const add = (items: readonly Binding[]) => bindings.push(...items.filter(item => wants([item.id])))
      add([{id: 'word-count', version: '1', tool: new WordCount()}, {id: 'text-report', version: '1', definition: reportDefinition, step: report}])
      add(stateTools(machine.state!, 'user'))
      add([contextTool({atCall: machine.queries.atCall.bind(machine.queries), value: machine.value.bind(machine), describeState: machine.describeState.bind(machine)})])
      add([{id: 'list_secrets', version: secrets.version, tool: secrets.tool}])
      const ui = new UIHost(machine, this.#clock, this.#renderers)
      held.owners.push(ui)
      add(ui.bindings)
      held.resources.push(ui.resource)
      add(instanceTools(machine, ui?.instanceScope))
      const drivers = contributions.flatMap(({value}) => value.drivers ?? [])
      let hosting: Hosting | undefined
      if (wants(hostingNames) || drivers.length || [...plan.values()].some(item => item.record.selection?.package.release && !item.record.selection.package.execution)) {
        hosting = new Hosting(machine, this.#clock,
          [new HttpServiceDriver(machine, this.#clock), ...drivers], grants, ui?.instanceScope,
          owner => available(owner.id) && plan.get(owner.id)?.record.version === owner.version)
        held.owners.push(hosting)
        held.services = hosting.services
        add(hosting.bindings)
        held.resources.push(hosting.resource, hosting.scheduleResource)
      }
      if (wants(communicationNames)) {
        const communication = new Communication(machine, this.#clock, grants, configured)
        held.owners.push(communication.observations)
        add(communication.bindings); held.resources.push(communication.resource)
      }
      if (wants(['notify'])) {
        const notifications = new Notifications(machine, this.#clock)
        add([notifications.binding]); held.resources.push(notifications.resource)
      }
      for (const {registration, value, attached, scoped} of contributions) {
        const publish = (items: readonly Binding[]) => bindings.push(...items.filter(item => !connectionScopes(registration.component.id).length || wants([item.id])))
        publish(value.bindings ?? [])
        for (const resource of value.resources ?? []) {
          if (!this.#shared.has(resource)) this.#shared.set(resource, new BorrowedResource(resource))
          held.resources.push(this.#shared.get(resource)!)
        }
        if (attached) {
          publish(attached.value.bindings)
          held.resources.push(...attached.value.resources ?? [])
        }
        const viewIds = new Set<string>()
        for (const view of value.views ?? []) {
          const available = /^[a-zA-Z0-9._-]{1,128}$/.test(view.id) && !!view.title && view.title.length <= 256 && !viewIds.has(view.id)
            && /^[a-zA-Z0-9._:/-]{1,128}$/.test(view.profile) && [...value.resources ?? [], ...attached?.value.resources ?? []].some(resource => resource.name === view.resource)
          viewIds.add(view.id)
          held.views.push({...view, owner: registration.component.id, revision: plan.get(registration.component.id)!.record.selection!.package.revision,
            available, ...(!available ? {reason: 'Invalid view declaration or unavailable owned resource'} : {})})
        }
        bindings.push(...scoped)
        const observation = observations.find(item => item.id === registration.component.id)!
        observation.status = 'ready'
        observation.capabilities = [...new Set([...value.bindings ?? [], ...attached?.value.bindings ?? [], ...scoped].map(binding => binding.id)
          .concat((value.drivers ?? []).flatMap(driver => driver.definition ? [driver.definition.name] : [])))]
        observation.providers = [...value.providers ?? [], ...registration.providers ?? []].map(provider => provider.id)
      }
      const packages = new Map<string, PackageComponent>()
      for (const [id, entry] of plan) {
        if (!entry.available || !entry.record.selection?.package.release || entry.record.selection.package.execution) continue
        packages.set(id, new PackageComponent(new ComponentAccess(machine, this.#clock, id, grants).content, entry.record, this.#profiles, uses => secrets.scoped(uses), this.#clock, hosting?.services))
      }
      const packageScope = new ComponentScope([...packages.values()])
      held.owners.push(packageScope)
      for (const [id, component] of packages) {
        const entry = plan.get(id)!
        if (!entry.available || !entry.record.selection?.package.release || entry.record.selection.package.execution) continue
        try {
          for (const dependency of Object.values(entry.record.selection.dependencies)) if (!available(dependency)) throw new Error('Required component activation failed: ' + dependency)
          const value = await packageScope.activate(component)
          new Bindings(value.bindings)
          if (value.bindings.some(binding => bindings.some(current => current.id === binding.id))
            || value.resources?.some(resource => resourceNames.has(resource.name))) throw new Error('Packaged component conflicts with an existing contribution')
          // Installed capabilities become candidates for future preparation.
          // Installation grants nothing to an existing agent or call.
          bindings.push(...value.bindings)
          held.resources.push(...value.resources ?? [])
          for (const resource of value.resources ?? []) resourceNames.add(resource.name)
          held.views.push(...component.views.map(view => ({...view, owner: id, revision: entry.record.selection!.package.revision, available: true})))
          const observation = observations.find(item => item.id === id)!
          observation.status = 'ready'; observation.capabilities = value.bindings.map(binding => binding.id)
        } catch (error) {
          failed(id, error)
          try {await packageScope.reject(component)} catch {failed(id, new Error('Packaged component admission failed and cleanup is unconfirmed'))}
        }
      }
      for (const [id, entry] of plan) if (!available(id)) {
        const pkg = entry.record.selection?.package
        held.unavailable.push(...(pkg?.capabilities ?? this.#packages.find(item => item.id === id)?.capabilities ?? []).map(name => pkg?.release && !pkg.execution ? id + '.' + name : name))
      }
      if (!drivers.some(driver => driver.definition?.name === 'start_service')) held.unavailable.push('start_service')
      return bindings
    } catch (error) {
      if (this.#attachments.has(machine)) await this.release(machine)
      else {
        const failures: unknown[] = []
        for (const owner of [...modules, secrets, scope, ...attachments].reverse()) try {await owner.close()} catch (failure) {failures.push(failure)}
        if (failures.length) throw new AggregateError([error, ...failures], 'Component bootstrap failed and cleanup is unconfirmed')
      }
      throw error
    }
  }

  validate(_capabilities: readonly string[], entry: string | undefined): void {
    // Availability is checked against the restored machine's installed packages
    // in assembly preparation, never against an empty distribution catalog.
    if (entry !== undefined && entry !== 'text-report' && !this.#registered.some(item => item.steps?.includes(entry))) throw new Error('Assembly entry must name an installation or configured step')
  }
  activeProviders(machine: Machine) {return this.#attachments.get(machine)!.providers}
  unavailable(machine: Machine) {return this.#attachments.get(machine)!.unavailable}
  environment(machine: Machine) {return this.#attachments.get(machine)!.environment}
  permissions(machine: Machine) {return this.#attachments.get(machine)!.permissions.permissions}
  async release(machine: Machine): Promise<void> {
    const held = this.#attachments.get(machine)
    if (!held) return
    this.#attachments.delete(machine)
    const errors: unknown[] = []
    for (const owner of [...held.owners].reverse()) try {await owner.close()} catch (error) {errors.push(error)}
    if (errors.length) throw new AggregateError(errors, 'Machine attachment cleanup is unconfirmed')
  }
  resources(machine: Machine): readonly Resource[] {
    const held = this.#attachments.get(machine)
    if (!held || this.#closing) throw new Error('Machine components are unavailable')
    return [new MachineConfiguration(machine, held.manager, this.#clock), new ComponentAdministration(held.manager, machine, this.#clock, this.#profiles, held.authority, held.permissions, async signal => {
      signal.throwIfAborted()
      return {bindings: held.observations, views: held.views, services: held.services ? await held.services.list() : []}
    }), new SecretAdministration(held.secrets, this.#clock), ...held.resources]
  }
  inspect() {
    return {host: [...this.#host?.inspect() ?? [], ...[...this.#attachments.values()].flatMap(held => held.scope.inspect())].filter(item => item.status !== 'configured'),
      machines: [...this.#attachments].map(([machine, held]) => ({machine: machine.id, installations: held.observations}))}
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
