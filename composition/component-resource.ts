import type {ComponentManager, ComponentRequest, ComponentActivation, ComponentSnapshot, ComponentReview} from '../machine/components.ts'
import {componentCapabilities} from '../machine/component-capabilities.ts'
import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import {type Json} from '../machine/memory/value.ts'
import {reviewUpdate, requireUpdateReview} from '../machine/updates.ts'
import type {HostChannel} from '../server/channel.ts'
import type {ComponentProfile} from '../components/profile.ts'
import type {MachinePermissions, PermissionSelection} from '../machine/permissions.ts'
import {acquireComponent} from '../components/package.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {developmentNames} from './development.ts'

// The authenticated administration adapter uses the machine's one installation
// owner. Selecting infrastructure never grants its operations to an agent.
export class ComponentAdministration implements HostChannel {
  readonly name = 'components'
  readonly #manager: ComponentManager
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #profiles: readonly ComponentProfile[]
  readonly #observe: (signal: AbortSignal, refresh?: string) => Promise<ComponentActivation>
  readonly #authority: MachinePermissions
  readonly #applied: PermissionSelection
  constructor(manager: ComponentManager, machine: Machine, clock: Clock, profiles: readonly ComponentProfile[],
    authority: MachinePermissions, applied: PermissionSelection,
    observe: (signal: AbortSignal, refresh?: string) => Promise<ComponentActivation>) {
    this.#manager = manager; this.#machine = machine; this.#clock = clock
    this.#profiles = profiles; this.#observe = observe
    this.#authority = authority; this.#applied = applied
  }
  async read(signal: AbortSignal): Promise<ComponentSnapshot> {
    signal.throwIfAborted()
    return {contract: 'components-v1', packages: this.#manager.packages, selections: await this.#manager.list(),
      permissions: {selected: await this.#authority.read(), applied: this.#applied},
      activation: await this.#observe(signal), application: 'next-host-open'}
  }
  async send(input: Json, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    if (isObject(input) && input.action === 'refresh-resources') {
      if (!hasKeys(input, ['action', 'id']) || typeof input.id !== 'string' || !input.id) throw new Error('Refresh resources with {action: "refresh-resources", id}; this only observes the selected component and grants no use')
      return await this.#observe(signal, input.id) as Json
    }
    if (isObject(input) && input.action === 'permissions') {
      if (!hasKeys(input, ['action', 'version', 'permissions']) || !Number.isSafeInteger(input.version) || Number(input.version) < 0 || !Array.isArray(input.permissions))
        throw new Error('Select {action: "permissions", version, permissions}; read the current version first. Explicit authorization applies on the next host opening and does not change accepted call grants.')
      const selections = await this.#manager.list()
      const available = new Set([...this.#applied.permissions, ...this.#machine.targets.filter(target => target.kind === 'tool').map(target => target.id),
        ...selections.flatMap(record => record.selection ? componentCapabilities(record.selection.package, record.id) : [])])
      if (input.permissions.some(id => typeof id !== 'string' || !available.has(id))) throw new Error('Permission names an unknown capability; install its component before authorization')
      const selected = await this.#authority.select(Number(input.version), input.permissions as string[], signal)
      return {selected, applied: this.#applied, application: 'next-host-open'}
    }
    if (isObject(input) && input.action === 'acquire') {
      if (!hasKeys(input, ['action', 'source', 'integrity']) || typeof input.source !== 'string' || typeof input.integrity !== 'string')
        throw new Error('Acquire {action: "acquire", source, integrity}; supply a file or HTTPS package and its expected byte digest. Acquisition does not select, start or grant the component.')
      const pkg = await acquireComponent(this.#machine, this.#manager, this.#profiles, input.source, input.integrity, signal)
      return {package: pkg, installed: false} as Json
    }
    if (!isObject(input) || !hasKeys(input, ['id', 'version', 'selection'], ['dryRun', 'review']) || typeof input.id !== 'string'
      || !Number.isSafeInteger(input.version) || Number(input.version) < 0
      || input.selection !== null && !isObject(input.selection) || input.dryRun !== undefined && input.dryRun !== true
      || input.review !== undefined && typeof input.review !== 'string')
      throw new Error('Select {id, version, selection}; selection names package, revision, enabled state and optional configuration and dependencies. Null removes the installation. Read the current version first. Changes apply on next host opening; this receipt does not stop existing work.')
    const request = input.selection as ComponentRequest | null
    const conditions = []
    if (input.dryRun || input.review !== undefined) {
      const change = {id: input.id, version: Number(input.version), selection: request}
      const check = await this.#manager.reviewUpdate(change)
      const observations = (await this.#observe(signal)).bindings.filter(item => check.affected.some(affected => affected.id === item.id))
      const capabilities = new Set([...check.affected.flatMap(item => item.capabilities), ...observations.flatMap(item => item.capabilities ?? [])])
      // Model connections and implementation-owned services can be dependencies
      // without a direct Tool name in the descriptor. Report conservative impact
      // instead of claiming that a matching family or schema proves compatibility.
      const uncertain = observations.some(item => item.providers?.length)
        || check.affected.some(item => !item.capabilities.length)
      const preparations = this.#machine.installations.filter(item => uncertain
        || item.installation.bindings.some(target => capabilities.has(target.id) || developmentNames.includes(target.id)))
      const applications = this.#machine.selections.flatMap(item => {
        const prepared = preparations.find(prepared => prepared.root === item.preparation)
        return prepared ? [{id: item.id, preparation: prepared.root,
          uncertain: uncertain || prepared.installation.bindings.some(target => developmentNames.includes(target.id)),
          capabilities: prepared.installation.bindings.filter(target => capabilities.has(target.id)).map(target => target.id)}] : []
      })
      conditions.push(...check.update.conditions)
      if (conditions.some(condition => this.#machine.state!.version(condition.namespace) !== condition.version))
        throw new Error('The configuration changed during review; read current state and review again')
      const result: ComponentReview = {...check, ...reviewUpdate(check.update, change,
        {check, applications, retained: preparations.map(item => item.root).sort()}), applications, retainedPreparations: preparations.length}
      if (input.dryRun) return result as Json
      requireUpdateReview(input.review!, result)
    }
    const selected = await this.#manager.select(input.id, Number(input.version), request, signal, conditions)
    return {selection: selected, application: 'next-host-open', activation: await this.#observe(signal)} as Json
  }
  async *subscribe(signal: AbortSignal) {
    while (!signal.aborted) {yield await this.read(signal); await this.#clock.wait(1000, signal)}
  }
}
