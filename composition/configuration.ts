import type {Machine} from '../machine/machine.ts'
import type {ComponentManager} from '../machine/components.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {HostChannel} from '../server/channel.ts'
import {isReference, reference} from '../machine/memory/memory.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {validateLimits, type ChildLimits} from '../machine/control/limits.ts'
import {distribution} from './distribution.ts'
import {readPackageRequests, readModelPreference, type MachineConfig} from './machine-config.ts'
import {readAssemblyConfiguration} from './assembly.ts'
import {buildFile} from './build.ts'
import {readInstallationConnections} from '../machine/installations.ts'
import {validateDefinition} from '../machine/control/tool-definition.ts'

// Configuration is a projection of the existing authoritative selections. It
// never mirrors them into a second file or creates another installation journal.
// Component activation and behavioral preparation retain their own contracts.
export class MachineConfiguration implements HostChannel {
  readonly name = 'configuration'
  readonly #machine: Machine
  readonly #components: ComponentManager
  readonly #clock: Clock
  readonly #appliedLimits: ChildLimits | undefined
  readonly #appliedModels: MachineConfig['models']
  readonly #appliedCapabilities: readonly string[] | undefined
  constructor(machine: Machine, components: ComponentManager, clock: Clock, appliedLimits?: ChildLimits, appliedModels?: MachineConfig['models'], appliedCapabilities?: readonly string[]) {
    this.#machine = machine; this.#components = components; this.#clock = clock
    this.#appliedLimits = appliedLimits && immutable(appliedLimits)
    this.#appliedModels = appliedModels && immutable(appliedModels)
    this.#appliedCapabilities = appliedCapabilities && immutable(appliedCapabilities)
  }
  async read(signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    const source = await this.#machine.state!.get('machine.configuration', 'source')
    const declaration = isReference(source.value) ? await this.#machine.value(source.value.$ref) : undefined
    const retained = declaration === undefined ? undefined : await readAssemblyConfiguration(declaration, ref => this.#machine.value(ref))
    const initial = retained?.packages ?? []
    const packages: Json[] = [], versions: Record<string, number> = Object.create(null)
    for (const record of await this.#components.list()) {
      versions[record.id] = record.version
      const selected = record.selection
      if (!selected) continue
      packages.push({package: distribution.selector(selected.package.id, selected.package.revision) ?? selected.package.id + '@' + selected.package.revision,
        ...(record.id === selected.package.id ? {} : {id: record.id}),
        ...(selected.enabled ? {} : {enabled: false}),
        ...(selected.configuration === undefined ? {} : {config: selected.configuration}),
        ...(Object.keys(selected.dependencies).length ? {dependencies: selected.dependencies} : {}),
        ...(selected.trusted === undefined ? {} : {trusted: selected.trusted})})
    }
    for (const selected of this.#machine.selections) {
      versions[selected.id] = selected.version
      if (!selected.root) continue
      // Retained roots pin exact application bytes, including locally built
      // applications without a published package name or release label.
      packages.push({id: selected.id, package: selected.root,
        ...(selected.preparation ? {preparation: selected.preparation} : {}),
        ...(selected.permissions === undefined ? {} : {permissions: selected.permissions}),
        ...(selected.connections === undefined ? {} : {connections: selected.connections})})
    }
    for (const request of initial) {
      if (!request.content && !distribution.manifest(request.package) && !/^[./]/.test(request.package)) continue
      const id = request.id ?? request.package.slice(0, request.package.lastIndexOf('@')).split('/').at(-1)!
      const {content: _content, ...configured} = request
      if (!this.#machine.selections.some(item => item.id === id)) packages.push({...configured, id})
    }
    return {configuration: {packages, ...(isObject(declaration) && declaration.entry !== null ? {entry: declaration.entry!} : {})}, versions,
      application: 'next-host-open', bundles: distribution.bundles,
      models: retained?.models && this.#appliedModels ? {version: source.version, selected: retained.models, applied: this.#appliedModels,
        reopenRequired: address(retained.models) !== address(this.#appliedModels)} : null,
      limits: retained?.limits && this.#appliedLimits ? {version: source.version, selected: retained.limits, applied: this.#appliedLimits,
        reopenRequired: address(retained.limits) !== address(this.#appliedLimits)} : null,
      capabilities: retained && this.#appliedCapabilities ? {version: source.version, selected: retained.capabilities ?? [], applied: this.#appliedCapabilities,
        reopenRequired: address(retained.capabilities ?? []) !== address(this.#appliedCapabilities)} : null}
  }
  async send(input: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    if (isObject(input) && (input.action === 'limits' || input.action === 'models' || input.action === 'capabilities')) {
      const field = input.action
      if (!hasKeys(input, ['action', 'version', field]) || !Number.isSafeInteger(input.version) || Number(input.version) < 1)
        throw new Error('Review the current configuration version and complete machine selection')
      let selected: Json
      if (field === 'limits') {
        if (!isObject(input.limits) || !hasKeys(input.limits, ['calls', 'steps', 'concurrency', 'timeout']))
          throw new Error('Review complete machine limits')
        const limits = immutable(input.limits) as ChildLimits
        validateLimits({calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: limits.timeout}, 0)
        selected = limits
      } else if (field === 'models') selected = readModelPreference(input.models)
      else {
        const names = input.capabilities
        if (!Array.isArray(names) || names.length > 512 || names.some(name => typeof name !== 'string') || new Set(names).size !== names.length)
          throw new Error('Host capabilities require distinct callable names')
        for (const name of names) validateDefinition({name: name as string, description: ''})
        selected = immutable(names)
      }
      const source = await this.#machine.state!.get('machine.configuration', 'source')
      if (source.version !== input.version) throw new Error('Machine configuration version conflict')
      if (!(field === 'limits' ? this.#appliedLimits : field === 'models' ? this.#appliedModels : this.#appliedCapabilities) || !isReference(source.value))
        throw new Error('Machine selection requires a retained assembly configuration')
      const declaration = await this.#machine.value(source.value.$ref)
      await readAssemblyConfiguration(declaration, ref => this.#machine.value(ref))
      if (!isObject(declaration)) throw new Error('Invalid retained machine configuration source')
      signal.throwIfAborted()
      // Retain one explicit selection; accepted work and permissions stay exact.
      // The next host open applies it before binding new preparations.
      const root = await this.#machine.retain({...declaration,
        [field]: field === 'models' ? reference(await this.#machine.retain(selected)) : selected})
      await this.#machine.state!.set('machine.configuration', 'source', source.version, reference(root), signal)
      return this.read(signal)
    }
    if (isObject(input) && input.action === 'capture') {
      if (!hasKeys(input, ['action', 'package']) || typeof input.package !== 'string') throw new Error('Capture requires one published package selector')
      const manifest = distribution.manifest(input.package)
      if (!manifest) throw new Error('The requested package is not in this distribution')
      // Capture from the trusted distribution only. This retains content;
      // preparation, permission review and installation remain separate steps.
      const bytes = await buildFile(manifest, this.#machine.targets.map(target => target.id), signal)
      signal.throwIfAborted()
      return {package: input.package, root: await this.#machine.admit(bytes)}
    }
    if (!isObject(input) || !hasKeys(input, ['id', 'version', 'selection']) || typeof input.id !== 'string'
      || !Number.isSafeInteger(input.version) || Number(input.version) < 0)
      throw new Error('Select {id, version, selection}. Read the current instance version first; null removes it.')
    const id = input.id, version = Number(input.version)
    const current = await this.#components.read(id)
    if (input.selection === null) {
      if (current.version) await this.#components.select(id, version, null, signal)
      else await this.#machine.selectInstallation(id, version, null)
    } else if (isObject(input.selection) && typeof input.selection.package === 'string' && input.selection.package.startsWith('sha256:')) {
      if (!hasKeys(input.selection, ['package'], ['preparation', 'permissions', 'connections'])) throw new Error('Retained content selects package and an exact preparation or pending permissions and connections')
      const root = input.selection.package, preparation = input.selection.preparation
      if (preparation !== undefined && (input.selection.permissions !== undefined || input.selection.connections !== undefined))
        throw new Error('An exact preparation already contains its permissions and connections')
      if (preparation !== undefined && (typeof preparation !== 'string' || !this.#machine.installations.some(item => item.root === preparation
        && (item.installation.package?.$ref ?? item.installation.composition.$ref) === root))) throw new Error('Preparation does not belong to the selected content')
      await this.#machine.selectInstallation(id, version, preparation as string | undefined ?? root,
        input.selection.permissions as readonly string[] | undefined, readInstallationConnections(input.selection.connections))
    } else {
      const request = readPackageRequests([input.selection])[0]!
      if (request.id !== undefined && request.id !== id) throw new Error('Selection cannot change its instance identity')
      const at = request.package.lastIndexOf('@'), published = distribution.component(request.package)?.package
      const pkg = published ?? this.#components.packages.find(item => item.id === request.package.slice(0, at) && item.revision === request.package.slice(at + 1))
      if (!pkg) throw new Error('Acquire the exact package and prepare behavioral content before selecting it')
      await this.#components.select(id, version, {package: pkg.id, revision: pkg.revision, enabled: request.enabled ?? true,
        ...(request.config === undefined ? {} : {configuration: request.config}),
        ...(request.dependencies === undefined ? {} : {dependencies: request.dependencies}),
        ...(request.trusted === undefined ? {} : {trusted: request.trusted})}, signal)
    }
    return this.read(signal)
  }
  async *subscribe(signal: AbortSignal) {
    while (!signal.aborted) {yield await this.read(signal); await this.#clock.wait(1000, signal)}
  }
}
