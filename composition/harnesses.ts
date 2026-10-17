import type {Machine} from '../machine/machine.ts'
import type {ComponentManager} from '../machine/components.ts'
import {componentCapabilities} from '../machine/component-capabilities.ts'
import {authorized, type MachinePermissions} from '../machine/permissions.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {HostChannel} from '../server/channel.ts'
import type {HarnessSnapshot, HarnessReview, HarnessChange} from '../server/harnesses.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {reviewUpdate, requireUpdateReview} from '../machine/updates.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import {agentId} from '../machine/agents.ts'
import {packageBundle, readPackage} from '../machine/package.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import type {ExecutableSource} from '../adapters/discovery/locations.ts'
import {sameInstallation, type RuntimeCandidate} from '../adapters/discovery/executables.ts'
import type {Installation} from '../machine/installations.ts'
import type {StateWrite} from '../machine/history/state.ts'
import {executableSources} from '../components/computer/host-location.ts'
import {HostComputerComponent} from '../components/computer/host-component.ts'
import {harnessProfiles, type HarnessProfile} from '../components/acp/profiles.ts'
import {HarnessComponent, type HarnessConfiguration} from '../components/acp/harness.ts'
import {bridgeIdentity} from '../components/acp/bridges/release.ts'
import {distribution} from './distribution.ts'
import {buildFile} from './build.ts'

const communication = ["machine.call.read", "machine.call.send", "machine.call.cancel", "machine.user.request", "machine.user.terminal", "machine.ui.unpublish"]
const conversationTools = ["machine.ui.publish", "machine.ui.send", "machine.session.read", "machine.session.state.read", "machine.session.state.write", "machine.catalog.read"]
const capabilities = [...communication, ...conversationTools]
const conversationVersion = '15'
const previousConversationVersions = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14']
const sessionCapabilities = {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}
const capabilityTitles: Readonly<Record<keyof typeof sessionCapabilities, string>> = {interaction: 'Ask you questions in forms',
  authentication: 'Sign in through Berry', workspace: 'Work with files and terminals in your folder', tools: 'Use the Berry tools you allow',
  attachments: 'Receive files you attach'}
type Observed = {source: ExecutableSource; runtime: RuntimeCandidate; profile: HarnessProfile; component: string; installation: string}
type Sources = Awaited<ReturnType<typeof executableSources>>

// Disposable host observations and review orchestration only. Components,
// Permissions and Installations retain one atomic Add through existing State.
// Opening a found item, subscribing or refreshing never runs the native agent;
// a refresh may only select Berry's newer conversation setup within the access
// an added agent already has (#upgrade).
export class HarnessDiscovery implements HostChannel {
  readonly name = 'harnesses'
  readonly #machine: Machine
  readonly #components: ComponentManager
  readonly #authority: MachinePermissions
  readonly #clock: Clock
  readonly #sources: (signal: AbortSignal) => Promise<Sources>
  readonly #activate: ((ids: readonly string[], signal: AbortSignal) => Promise<void>) | undefined
  readonly #lifetime = new AbortController()
  #observed = new Map<string, Observed>()
  #unavailable: readonly string[] = []
  #incomplete = true
  #scanning: Promise<void> | undefined
  #observedAt: number | null = null
  #attemptedAt: number | null = null
  // Automatic setup updates that failed, by installation; the person decides.
  readonly #refused = new Map<string, string>()
  constructor(machine: Machine, components: ComponentManager, authority: MachinePermissions, clock: Clock,
    workspace: string, environment: Readonly<Record<string, string>>, sources?: (signal: AbortSignal) => Promise<Sources>,
    activate?: (ids: readonly string[], signal: AbortSignal) => Promise<void>) {
    this.#machine = machine; this.#components = components; this.#authority = authority; this.#clock = clock
    this.#sources = sources ?? (signal => executableSources(workspace, environment, signal))
    this.#activate = activate
  }
  #scan(): Promise<void> {
    if (this.#scanning) return this.#scanning
    this.#lifetime.signal.throwIfAborted()
    const signal = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(20000)])
    const work = (async () => {
      const {sources, unavailable} = await this.#sources(signal)
      const next = new Map<string, Observed>(), failures = [...unavailable]
      let incomplete = unavailable.length > 0
      const results = await Promise.allSettled(sources.map(async source => {
        const inventory = await source.scan(harnessProfiles.map(profile => profile.discovery), signal)
        return {source, inventory}
      }))
      for (const [index, result] of results.entries()) {
        const source = sources[index]!
        if (result.status === 'rejected') {failures.push(source.location.label); incomplete = true; await source.close(); continue}
        incomplete ||= result.value.inventory.incomplete
        const physical = new Set<string>()
        for (const runtime of result.value.inventory.candidates) {
          if (next.size >= 512) {incomplete = true; break}
          const profile = harnessProfiles.find(profile => profile.id === runtime.profile)!
          const file = address([profile.id, runtime.resolved])
          if (physical.has(file)) continue
          physical.add(file)
          const key = address([source.location.id, profile.id, runtime.path]).slice(7, 27)
          const component = 'harness-' + profile.id + '-' + key
          next.set(key, {source, runtime, profile, component, installation: component + '-agent'})
        }
        if (![...next.values()].some(item => item.source === source)) await source.close()
      }
      if (signal.aborted) {await Promise.allSettled(sources.map(source => source.close())); signal.throwIfAborted()}
      const previous = new Set([...this.#observed.values()].map(item => item.source))
      this.#observed = next; this.#unavailable = failures; this.#incomplete = incomplete; this.#observedAt = this.#clock.now()
      await Promise.allSettled([...previous].map(source => source.close()))
      for (const item of next.values()) if (!this.#refused.has(item.installation))
        await this.#upgrade(item, signal).catch(error => {this.#refused.set(item.installation, error instanceof Error ? error.message : String(error))})
    })().catch(error => {this.#unavailable = ['Discovery did not complete']; this.#incomplete = true; throw error})
      .finally(() => {this.#attemptedAt = this.#clock.now(); if (this.#scanning === work) this.#scanning = undefined})
    this.#scanning = work
    return work
  }
  async read(signal: AbortSignal): Promise<HarnessSnapshot> {
    signal.throwIfAborted()
    if ((this.#attemptedAt === null || this.#clock.now() - this.#attemptedAt >= 60000) && !this.#scanning) void this.#scan().catch(() => {})
    return this.snapshot(signal)
  }
  // Cached observation is safe in a recorded prompt reader. Refresh belongs to
  // this channel's lifetime and explicit management, never to template rendering.
  async snapshot(signal: AbortSignal): Promise<HarnessSnapshot> {
    signal.throwIfAborted()
    // The person has one of each agent. Berry offers the copy on this computer's
    // own system first (sources are observed in that order) and, once a copy is
    // added, no other: where an agent runs is Berry's decision, not a choice.
    const added = (item: Observed) => this.#machine.selections.some(selection => selection.id === item.installation && selection.root)
    const observed = [...this.#observed], offered = observed.filter(([, item]) => {
      const copies = observed.filter(([, other]) => other.profile.id === item.profile.id).map(([, other]) => other)
      return copies.some(added) ? added(item) : copies[0] === item
    })
    return {contract: 'harnesses-v1', observedAt: this.#observedAt, attemptedAt: this.#attemptedAt, scanning: !!this.#scanning, incomplete: this.#incomplete, unavailable: this.#unavailable,
      candidates: await Promise.all(offered.map(async ([id, item]) => {
        const selected = this.#machine.selections.find(selection => selection.id === item.installation && selection.root)
        const icons = item.profile.icons
        return {id, title: item.profile.title, description: item.profile.description, ...(icons ? {icons} : {}), location: item.source.location.label, path: item.runtime.path,
          ...(selected ? {installed: agentId(item.installation, 'conversation'), pending: !selected.preparation, changes: await this.#changes(item)} : {})}
      }))}
  }
  // The one account of what differs between an added agent's reviewed setup
  // and this computer now, and which differences need the person.
  async #changes(item: Observed): Promise<readonly HarnessChange[]> {
    const saved = (await this.#components.read(item.component)).selection?.configuration as HarnessConfiguration | undefined
    if (!saved) return []
    const changes: HarnessChange[] = [], approved = saved.runtime.candidate, current = item.runtime
    if (approved.id !== current.id) changes.push(sameInstallation(approved, current)
      ? {kind: 'updated', review: false, at: Number(BigInt(current.observation.changed) / 1000000n)}
      : {kind: 'moved', review: true, from: approved.resolved, to: current.resolved})
    if (saved.bridge !== bridgeIdentity(item.profile)) changes.push({kind: 'connection', review: false})
    const upgrade = await this.#setup(item, saved)
    if (upgrade) {
      const titles = new Map([...this.#machine.targets.map(target => [target.id, target.definition.title ?? target.definition.name] as const),
        ...Object.entries(capabilityTitles).map(([key, title]) => ['session.' + key, title] as const)])
      changes.push({kind: 'setup', review: upgrade.added.length > 0 || this.#refused.has(item.installation),
        access: upgrade.added.map(id => ({id, title: titles.get(id) ?? id}))})
    }
    return changes
  }
  // Berry's newer conversation setup for an added agent, when it has one.
  async #setup(item: Observed, saved: HarnessConfiguration) {
    const selected = this.#machine.selections.find(selection => selection.id === item.installation && selection.root)
    const prepared = this.#machine.installations.find(entry => entry.root === selected?.preparation)
    if (!selected || prepared?.package?.name !== 'berry/harness-' + item.profile.id || !previousConversationVersions.includes(prepared.package.version)) return undefined
    return setupUpgrade(this.#machine, prepared.installation, item.component, saved, (await this.#authority.read()).permissions)
  }
  // A newer conversation setup within the access the agent already has needs
  // no decision: it is prepared now and selected for new conversations, while
  // existing ones keep their own preparation. The component is not changed.
  async #upgrade(item: Observed, signal: AbortSignal): Promise<void> {
    const machine = this.#machine, conditions = ['machine.components', 'machine.component-packages', 'machine.permissions', 'selected.installations']
      .map(namespace => ({namespace, version: machine.state!.version(namespace)}))
    const saved = (await this.#components.read(item.component)).selection?.configuration as HarnessConfiguration | undefined
    const upgrade = saved && await this.#setup(item, saved)
    const selected = machine.selections.find(selection => selection.id === item.installation && selection.root)
    if (!upgrade || upgrade.added.length || !selected) return
    const preparation = await machine.prepare(await this.#bundle(item, signal), upgrade.permissions, upgrade.connections)
    signal.throwIfAborted()
    await machine.selectInstallation(selected.id, selected.version, preparation, undefined, undefined, {conditions, related: []})
  }
  async #review(id: string, signal: AbortSignal, operation: 'add' | 'update' = 'add', requestedAccess?: readonly string[]) {
    const held = this.#observed.get(id)
    if (!held) throw new Error('This detected agent is no longer available; refresh the list')
    const machine = this.#machine, {source, runtime, profile, component, installation} = held
    if (capabilities.some(id => !machine.targets.some(target => target.id === id)))
      throw new Error('This machine distribution does not supply the communication capabilities needed by external agents')
    const conditions = ['machine.components', 'machine.component-packages', 'machine.permissions', 'selected.installations']
      .map(namespace => ({namespace, version: machine.state!.version(namespace)}))
    const endpoint = immutable(source.endpoint)
    if (operation === 'add') {
      const aliases = (await this.#components.list()).filter(record => record.id !== component && record.selection?.enabled
        && ['harness', 'acp'].includes(record.selection.package.id))
      if (aliases.some(record => {
        const value = record.selection!.configuration as HarnessConfiguration
        return value.runtime?.candidate.profile === profile.id && value.home === source.location.home
          && address(value.location ?? {kind: 'local'}) === address(endpoint)
      })) throw new Error('This native account already has a writable harness source. Open or update that source instead of adding an alias.')
    }
    const runtimeReview = await source.review(runtime, [profile.discovery], signal)
    const previous = await this.#components.read(component), ceiling = await this.#authority.read()
    const granted = new Set(authorized(ceiling.permissions, machine.targets))
    const selected = machine.selections.find(item => item.id === installation)
    if (selected?.root && operation === 'add') throw new Error('This agent has already been added; open its existing entry')
    const packaged = machinePackage(machine, selected?.preparation)
    const upgrade = operation === 'update' && packaged?.name === 'berry/harness-' + profile.id && previousConversationVersions.includes(packaged.version)
    const content = operation === 'update' && selected?.root && !upgrade ? selected.root : await machine.admit(await this.#bundle(held, signal))
    // Use the preparation loader's own eligibility projection. Raw machine
    // Targets also include model connections and unavailable implementations.
    const inspection = await machine.inspectBundle(content, {'acp.session': component + '.session'})
    const owners = (await this.#components.list()).flatMap(record => {
      const selected = record.selection
      if (!selected?.enabled || !selected.package.presentation) return []
      const capabilities = componentCapabilities(selected.package, record.id)
      return capabilities.length === 1 ? [{id: capabilities[0]!, title: selected.package.presentation.name}] : []
    })
    const toolChoices = inspection.permissions.filter(tool => tool.available && granted.has(tool.id)
      && !capabilities.includes(tool.id) && !tool.id.startsWith(component + '.')).map(tool => ({id: tool.id,
        title: owners.find(owner => owner.id === tool.id)?.title ?? tool.title, description: tool.description.slice(0, 1024)})).sort((a, b) => a.id.localeCompare(b.id))
    if (requestedAccess?.some(id => !toolChoices.some(tool => tool.id === id)))
      throw new Error('Choose only currently available tools permitted in this machine; connecting a service does not grant access')
    if (operation === 'update') {
      if (!selected?.root || !selected.preparation || previous.selection?.package.id !== HarnessComponent.package.id
        || !previous.selection.enabled) throw new Error('Select an active installed agent before reviewing its connection update')
      const saved = previous.selection.configuration as HarnessConfiguration
      if (saved.runtime.candidate.profile !== runtime.profile || saved.runtime.candidate.path !== runtime.path
        || saved.runtime.candidate.platform !== runtime.platform || saved.home !== source.location.home
        || saved.cwd !== source.location.workspace
        || address(saved.location) !== address(endpoint))
        throw new Error('This update must retain the original native account, workspace and execution host')
      const prepared = machine.installations.find(item => item.root === selected.preparation)!.installation
      const connections = prepared.connections
      if (!connections || connections['acp.session']?.split('.').slice(0, -1).join('.') !== component)
        throw new Error('This agent no longer uses the detected installation')
      if (prepared.permissions.some(permission => !granted.has(permission) && !retired(machine, permission)
        && (requestedAccess === undefined || capabilities.includes(permission) || requestedAccess.includes(permission))))
        throw new Error('This agent requires access that is no longer granted. Review its permissions in settings before updating')
      const setup = upgrade ? setupUpgrade(machine, prepared, component, saved, ceiling.permissions) : undefined
      const originalPermissions = setup?.permissions ?? prepared.permissions
      const access = requestedAccess ?? originalPermissions.filter(id => !capabilities.includes(id) && !id.startsWith(component + '.'))
      const permissions = requestedAccess === undefined ? originalPermissions : [...new Set([
        ...originalPermissions.filter(id => capabilities.includes(id) || id.startsWith(component + '.')), ...access])]
      const config = {...saved, ...(upgrade ? {session: sessionCapabilities} : {}), runtime: runtimeReview, bridge: bridgeIdentity(profile)}
      const related = [await this.#components.selectionWrite(component, previous.version, {...previous.selection,
        revision: HarnessComponent.package.revision, package: HarnessComponent.package.id, configuration: config})]
      if (upgrade) related.push(this.#authority.selectionWrite(ceiling.version, [...new Set([...ceiling.permissions, ...permissions, component + '.sessions'])]))
      const request = {id: installation, version: selected.version, root: content,
        permissions, connections: setup?.connections ?? connections}
      if (conditions.some(condition => machine.state!.version(condition.namespace) !== condition.version))
        throw new Error('Machine setup changed during review; review this agent again')
      const update = reviewUpdate({owner: 'component', machineId: machine.id, generation: machine.generation,
        activation: 'next-host-open', conditions}, request, {operation, runtime: runtimeReview, configuration: config, related})
      const view: HarnessReview = {candidate: id, title: profile.title, location: source.location.label, path: runtime.path,
        workspace: config.cwd, review: update.review, installation, permissions, access, tools: toolChoices, operation, application: 'next-host-open',
        changes: await this.#changes(held)}
      return {view, update, request, related, components: [component]}
    }
    const related: StateWrite[] = []
    let computer: string
    if (endpoint.kind !== 'local') {
      const configuration = {endpoint, workspace: source.location.workspace}
      computer = 'host-' + address(configuration).slice(7, 27)
      const current = await this.#components.read(computer)
      if (current.selection) {
        if (!current.selection.enabled || current.selection.package.id !== HostComputerComponent.package.id
          || current.selection.package.revision !== HostComputerComponent.package.revision
          || address(current.selection.configuration) !== address(configuration)) throw new Error('The selected host environment needs review in component settings')
      } else related.push(await this.#components.selectionWrite(computer, current.version, {package: HostComputerComponent.package.id,
        revision: HostComputerComponent.package.revision, enabled: true, configuration}))
    } else {
      const computers = (await this.#components.list()).filter(item => item.selection?.enabled && item.selection.package.id === 'computer'
        && !Object.keys(item.selection.dependencies).length)
      if (computers.length !== 1) throw new Error('Select one available local Computer before adding a native agent')
      computer = computers[0]!.id
    }
    const config: HarnessConfiguration = {runtime: runtimeReview, cwd: source.location.workspace, home: source.location.home,
      session: sessionCapabilities,
      timeouts: {setup: 60, work: 1800, human: 900},
      bridge: bridgeIdentity(profile), location: endpoint}
    const componentWrite = await this.#components.selectionWrite(component, previous.version, {package: HarnessComponent.package.id,
      revision: HarnessComponent.package.revision, enabled: true, configuration: config, dependencies: {computer}})
    const access = requestedAccess ?? []
    const permissions = [component + '.session', ...capabilities, ...access]
    const permissionWrite = this.#authority.selectionWrite(ceiling.version, [...new Set([...ceiling.permissions, ...permissions, component + '.sessions', component + '.history'])])
    const request = {id: installation, version: selected?.version ?? 0, root: content, permissions,
      connections: {'acp.session': component + '.session'}}
    related.push(componentWrite, permissionWrite)
    const evidence = {candidate: id, runtime: runtimeReview, configuration: config, related, request}
    if (conditions.some(condition => machine.state!.version(condition.namespace) !== condition.version))
      throw new Error('Machine setup changed during review; review this agent again')
    const application = this.#activate ? 'new-sessions' : 'next-host-open'
    const update = reviewUpdate({owner: 'component', machineId: machine.id, generation: machine.generation, activation: application, conditions}, request, evidence)
    const view: HarnessReview = {candidate: id, title: profile.title, location: source.location.label, path: runtime.path,
      workspace: config.cwd, review: update.review, installation, permissions, access, tools: toolChoices, application}
    return {view, update, request, related, components: [component]}
  }
  async #bundle({profile}: Observed, signal: AbortSignal): Promise<Uint8Array> {
    const bytes = await buildFile(distribution.manifest('berry/acp-conversation@1')!, ['acp.session', ...capabilities], signal)
    const {memory, root} = importBundle(bytes), packaged = readPackage(memory.get(root))
    return packageBundle(exportBundle(memory, packaged.content.$ref),
      {name: 'berry/harness-' + profile.id, version: conversationVersion},
      {conversation: {title: profile.title, description: profile.description, welcome: profile.welcome, ...(profile.icons ? {icons: profile.icons} : {}), entry: 'conversation'}})
  }
  async send(input: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    if (!isObject(input) || typeof input.action !== 'string') throw new Error('Choose a discovered agent before adding it')
    if (input.action === 'refresh' && hasKeys(input, ['action'])) {await this.#scan(); return this.read(signal) as Promise<Json>}
    const reviewing = input.action === 'review' || input.action === 'review-update'
    if (!['review', 'add', 'review-update', 'update'].includes(input.action) || !hasKeys(input, ['action', 'candidate'], reviewing ? ['access'] : ['review', 'access'])
      || typeof input.candidate !== 'string' || !reviewing && typeof input.review !== 'string'
      || input.access !== undefined && (!Array.isArray(input.access) || input.access.length > 256 || input.access.some(id => typeof id !== 'string') || new Set(input.access).size !== input.access.length)) throw new Error('Invalid detected-agent request')
    const prepared = await this.#review(input.candidate, signal, input.action === 'review-update' || input.action === 'update' ? 'update' : 'add', input.access as readonly string[] | undefined)
    if (reviewing) return prepared.view as Json
    requireUpdateReview(String(input.review), prepared.update)
    signal.throwIfAborted()
    const {request} = prepared
    const selected = await this.#machine.selectInstallation(request.id, request.version, request.root, request.permissions, request.connections,
      {conditions: prepared.update.update.conditions, related: prepared.related})
    if (prepared.view.application === 'new-sessions') {
      await this.#activate!(prepared.components, signal)
      if (!this.#machine.selections.find(item => item.id === selected.id)?.preparation)
        throw new Error('The agent was saved but could not be prepared. Review its connection in Agents.')
    }
    return immutable({installation: selected.id, agent: agentId(selected.id, 'conversation'), application: prepared.view.application})
  }
  async *subscribe(signal: AbortSignal) {
    while (!signal.aborted) {yield await this.read(signal); await this.#clock.wait(1000, signal)}
  }
  async close(): Promise<void> {
    this.#lifetime.abort()
    await this.#scanning?.catch(() => {})
    await Promise.allSettled([...new Set([...this.#observed.values()].map(item => item.source))].map(source => source.close()))
    this.#observed.clear()
  }
}

// Berry's newer conversation setup: the agent's own grants with the
// connection's current Tool and the conversation Tools. `added` is the access
// it would gain, including a session capability the agent was not given.
// A machine Tool this app no longer supplies grants nothing. An earlier setup's
// grant of it is dropped on upgrade, never asked for again or kept as access.
function retired(machine: Machine, id: string): boolean {
  return id.startsWith('machine.') && !machine.targets.some(target => target.id === id)
}

// The newer setup keeps the agent's still-supplied grants and asks for every
// capability it needs that the earlier preparation lacks.
function setupUpgrade(machine: Machine, prepared: Installation, component: string, saved: HarnessConfiguration, ceiling: readonly string[]) {
  const connections = prepared.connections ?? {}, connection = component + '.session'
  const permissions = [...new Set([...prepared.permissions.filter(id => !retired(machine, id))
    .map(id => id === connections['acp.session'] ? connection : id), ...capabilities])]
  const sessions = Object.entries(sessionCapabilities).filter(([key, value]) => value && !saved.session[key as keyof typeof sessionCapabilities])
  const added = [...new Set([...permissions.filter(id => !prepared.permissions.includes(id)),
    ...[...permissions, component + '.sessions'].filter(id => !ceiling.includes(id)), ...sessions.map(([key]) => 'session.' + key)])]
  return {permissions, connections: {...connections, 'acp.session': connection}, added}
}

function machinePackage(machine: Machine, preparation?: string) {
  return machine.installations.find(item => item.root === preparation)?.package
}
