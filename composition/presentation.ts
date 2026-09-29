import type { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateInput, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference, isReference } from '../machine/memory/memory.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { Surfaces, UIRefusal, type Publication, type UIAction } from '../machine/ui/surfaces.ts'
import { readSurface, type SurfaceReference } from '../machine/ui/content.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { siteFiles } from '../routines/site.ts'
import { Site } from '../server/site.ts'
import { uiClient } from '../server/ui-client.ts'
import type { Resource } from '../server/resource.ts'
import { actionSchema, bindInterfaceActions, readInterfaces } from '../routines/interfaces.ts'

const sourceSchema = {type: 'object', properties: {surface: {type: 'string'}, revision: {type: 'integer'}}, required: ['surface', 'revision'], additionalProperties: false} as const
const publish: ToolDefinition = {name: 'publish_ui', description: 'Publish packaged HTML as a retained UI surface, usable in conversation or independently. Bind named actions to finite exports of this exact prepared root, within caller grants. Opening a view is separate from publication. Return references only through an explicit presentation output.',
  input: {type: 'object', properties: {title: {type: 'string'}, fallback: {type: 'string'}, root: {type: 'string'}, index: {type: 'string'}, previous: sourceSchema,
    actions: {type: 'array', items: actionSchema}}, required: ['title', 'fallback', 'root', 'index', 'actions'], additionalProperties: false}, output: {type: 'object'}}
const retire: ToolDefinition = {name: 'retire_ui', description: 'Retire an owned UI revision. New actions are refused; accepted work and exact historical content remain.',
  input: sourceSchema, output: {type: 'object'}}
const instanceContext: ToolDefinition = {name: 'get_instance_context', description: 'Read the stable root instance identity of this accepted call. For attached UI actions, returns their explicitly bound instance and source. This is naming/provenance, not a grant to another conversation, files or state. Standalone UI actions have no attached instance.',
  input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'object'}}
type PublicationInput = {title: string; fallback: string; root: string; index: string; previous?: SurfaceReference;
  actions: {name: string; entry: string; uses: number; limits: UIAction['limits']}[]}
type Mount = {opening: Promise<{site: Site; url: string}>; expiresAt: number; lifetime: AbortController}
const mountLifetime = 90000

// Binds machine publication to packaged HTML and disposable HTTP views. Neither
// the page nor its URL receives the owner token or arbitrary invocation access.
export class Presentation {
  readonly surfaces: Surfaces
  readonly bindings: readonly Binding[]
  readonly resource: Resource
  readonly #machine: Machine
  readonly #views = new Map<string, Mount>()
  readonly #clock: Clock
  #closed = false

  constructor(machine: Machine, clock: Clock) {
    if (!machine.state) throw new Error('Presentation requires persistent state')
    this.#machine = machine
    this.#clock = clock
    this.surfaces = new Surfaces(machine.state, clock, async interaction => {
      // Recover admitted work even when its old binding is currently unavailable.
      const existing = machine.queries.request(interaction.id)
      if (existing) return existing
      return machine.start(interaction.target, interaction.input, interaction.permissions, interaction.limits, interaction.id)
    })
    this.bindings = [publish, retire, instanceContext].map(definition => ({id: definition.name,
      version: address({implementation: 'ui-publication-v1', definition}), tool: {definition, execute: async (input, call) => {
        validateInput(definition, input)
        call.signal.throwIfAborted()
        try {
          const accepted = await machine.queries.atCall(call.id), caller = machine.inspect(accepted.id)
          const receipt = caller.calls.find(item => item.id === call.id)
          if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id !== definition.name) throw new UIRefusal('UI publication requires an active admitted call')
          const owner = machine.queries.first(caller.rootId)
          if (definition.name === instanceContext.name) {
            const root = machine.inspect(owner)
            if (root.requestId?.startsWith('ui:')) {
              const context = await this.surfaces.context(root.requestId)
              if (!context || context.interaction.target !== root.target.id || !context.publication.instanceId) throw new UIRefusal('This UI action has no attached instance')
              return {isError: false, content: {instanceId: context.publication.instanceId, source: context.interaction.source}}
            }
            return {isError: false, content: {instanceId: owner}}
          }
          let result: Publication
          if (definition.name === retire.name) {
            const source = readSurface(input), previous = await this.surfaces.resolve(source)
            if (previous.owner !== owner) throw new UIRefusal('Surface is outside this agent instance')
            result = await this.surfaces.publish(owner, call.id, {...previous, active: false}, source, call.signal)
          } else {
            const args = input as PublicationInput, installation = this.#installed(args.root)
            let actions: readonly UIAction[]
            try { actions = bindInterfaceActions(args.root, installation, args.actions, caller.permissions) }
            catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid UI actions') }
            const document = {format: 'html', content: {root: reference(args.root), index: args.index}}
            await this.#files(document)
            // Preserve old unassociated lineages; only new publications acquire
            // the actual publishing instance, never a page-supplied identity.
            const instanceId = args.previous ? (await this.surfaces.resolve(args.previous)).instanceId : owner
            result = await this.surfaces.publish(owner, call.id, {title: args.title, fallback: args.fallback, document, actions, active: true,
              ...(instanceId ? {instanceId} : {})}, args.previous, call.signal)
          }
          return {isError: false, content: {surface: result.surface, revision: result.revision}}
        } catch (error) {
          if (error instanceof UIRefusal) return {isError: true, content: {error: error.message}}
          throw error
        }
      }}}))
    const summary = (p: Publication) => ({surface: p.surface, revision: p.revision, title: p.title, fallback: p.fallback, active: p.active, format: p.document.format,
      ...(p.instanceId ? {instanceId: p.instanceId} : {})})
    let pending: readonly {id: string; error: string}[] = []
    this.resource = {name: 'ui', open: async () => { pending = await this.surfaces.recover() }, close: () => this.close(),
      read: async () => ({items: (await this.surfaces.list()).map(summary), offers: await this.offers(),
        pending: (await this.surfaces.pending()).map(item => ({id: item.id, source: item.source,
          error: pending.find(previous => previous.id === item.id)?.error ?? 'Action admission acknowledgement is unresolved'}))}),
      send: async (value, signal) => {
        signal.throwIfAborted()
        if (isObject(value) && value.operation === 'offers' && hasKeys(value, ['operation', 'instanceId']) && typeof value.instanceId === 'string') {
          return {items: await this.instanceOffers(value.instanceId)}
        }
        if (isObject(value) && (value.operation === 'act' || value.operation === 'inspect')) {
          const fields = value.operation === 'act' ? ['action', 'input', 'requestId'] : ['interactionId']
          if (!hasKeys(value, ['operation', 'machineId', 'generation', 'source', ...fields])
            || value.machineId !== machine.id || value.generation !== machine.generation) throw new UIRefusal('UI machine identity or generation changed')
          const source = readSurface(value.source)
          if (value.operation === 'act') {
            if (typeof value.action !== 'string' || typeof value.requestId !== 'string') throw new UIRefusal('Invalid UI action')
            return this.#act(source, value.action, value.input as Json, value.requestId)
          }
          if (typeof value.interactionId !== 'string') throw new UIRefusal('Invalid UI interaction')
          return this.#inspect(source, value.interactionId)
        }
        if (isObject(value) && value.operation === 'launch') {
          if (!hasKeys(value, ['operation', 'root', 'name', 'requestId', ...(value.instanceId === undefined ? [] : ['instanceId'])]) || typeof value.root !== 'string' || typeof value.name !== 'string'
            || value.instanceId !== undefined && typeof value.instanceId !== 'string'
            || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new UIRefusal('Invalid interface launch')
          return this.launch(value.root, value.name, value.requestId, signal, value.instanceId as string | undefined)
        }
        if (!isObject(value) || !['resolve', 'mount', 'unmount', 'renew'].includes(String(value.operation))
          || !hasKeys(value, value.operation === 'resolve' ? ['operation', 'source'] : ['operation', 'source', 'mount'])) throw new UIRefusal('Unknown UI operation')
        const source = readSurface(value.source), publication = await this.surfaces.resolve(source)
        if (value.operation !== 'resolve' && (typeof value.mount !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.mount))) throw new UIRefusal('Invalid mount identity')
        if (value.operation === 'unmount') { await this.unmount(source, value.mount as string); return {closed: true} }
        if (value.operation === 'renew') { this.renew(source, value.mount as string); return {renewed: true} }
        const head = (await this.surfaces.list()).find(item => item.surface === source.surface)!
        return {...summary(publication), current: head.revision === source.revision && head.active,
          ...(value.operation === 'mount' ? {url: await this.mount(source, value.mount as string)} : {})}
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
  }

  async #declared(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found) throw new UIRefusal('Unknown prepared UI root')
    const definition = await this.#machine.value(found.installation.composition.$ref)
    if (!isObject(definition) || definition.implementation !== 'composition-v1') throw new UIRefusal('Unsupported interface composition')
    return {found, interfaces: definition.interfaces === undefined ? [] : readInterfaces(definition.interfaces)}
  }

  async offers() {
    const groups = await Promise.all(this.#machine.selections.filter(selection => selection.root !== null).map(async selection => {
      const {found, interfaces} = await this.#declared(selection.root!)
      return interfaces.map(offer => ({root: found.root, name: offer.name, title: offer.title, fallback: offer.fallback, selection,
        ...(offer.scope ? {scope: offer.scope} : {}),
        ...(offer.entry ? {target: found.installation.exports.find(entry => entry.name === offer.entry)!.target} : {}),
        available: found.available, ...(found.reason ? {reason: found.reason} : {})}))
    }))
    return groups.flat()
  }

  #instance(id: string) {
    const initial = this.#machine.inspect(id)
    if (initial.parentCallId !== null || initial.previousExecutionId !== undefined) throw new UIRefusal('Attach the initial root instance, not a child or continuation')
    return initial
  }

  async instanceOffers(instanceId: string) {
    const initial = this.#instance(instanceId)
    const groups = await Promise.all(this.#machine.installations.filter(({installation}) => installation.exports.some(entry => entry.target === initial.target.id)
      && installation.bindings.some(binding => binding.id === initial.target.id && binding.version === initial.target.version)).map(async found => {
      const {interfaces} = await this.#declared(found.root)
      return interfaces.filter(offer => offer.scope === 'instance' && found.installation.exports.some(entry => entry.name === offer.entry && entry.target === initial.target.id))
        .map(offer => ({root: found.root, name: offer.name, title: offer.title, fallback: offer.fallback, scope: 'instance' as const, instanceId,
          target: initial.target.id, available: found.available, ...(found.reason ? {reason: found.reason} : {})}))
    }))
    return groups.flat()
  }

  // Owner API: selecting an already prepared interface grants only its recorded
  // handlers. No routine or agent instance is fabricated just to open graphics.
  async launch(root: string, name: string, requestId: string, signal?: AbortSignal, instanceId?: string): Promise<SurfaceReference> {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new UIRefusal('Invalid interface launch identity')
    const owner = `interface:${address(instanceId === undefined ? [root, name, requestId] : [root, name, requestId, instanceId]).slice(7)}`
    const prior = await this.surfaces.published(owner, 'launch')
    if (prior) return {surface: prior.surface, revision: prior.revision}
    const installation = this.#installed(root), {interfaces} = await this.#declared(root)
    const offer = interfaces.find(item => item.name === name)
    if (!offer) throw new UIRefusal('Unknown declared interface')
    if ((offer.scope === 'instance') !== (instanceId !== undefined)) throw new UIRefusal('This interface requires its declared instance scope')
    if (instanceId !== undefined) {
      const initial = this.#instance(instanceId), target = installation.exports.find(entry => entry.name === offer.entry)?.target
      if (target !== initial.target.id || !installation.bindings.some(binding => binding.id === target && binding.version === initial.target.version)) throw new UIRefusal('Interface does not belong to this exact instance binding')
    }
    const document = {format: offer.format, content: {root: reference(root), index: offer.index}}
    const actions = bindInterfaceActions(root, installation, offer.actions, installation.permissions)
    await this.#files(document)
    const publication = await this.surfaces.publish(owner, 'launch', {title: offer.title, fallback: offer.fallback, document, actions, active: true,
      ...(instanceId === undefined ? {} : {instanceId})}, undefined, signal)
    return {surface: publication.surface, revision: publication.revision}
  }

  #installed(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found?.available) throw new UIRefusal(found?.reason ?? 'Unknown prepared UI root')
    return found.installation
  }

  async #files(document: Publication['document']) {
    const value = document.content
    if (document.format !== 'html' || !isObject(value) || !hasKeys(value, ['root', 'index']) || !isReference(value.root!) || typeof value.index !== 'string') throw new UIRefusal('Unsupported UI document')
    const source = this.#installed(value.root.$ref), graph = importBundle(await this.#machine.export(source.composition.$ref))
    try { return siteFiles(ref => graph.memory.get(ref), graph.root, value.index) }
    catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid HTML resources') }
  }

  async #act(source: SurfaceReference, name: string, input: Json, requestId: string): Promise<Json> {
    try {
      const interaction = await this.surfaces.accept(source, name, input, requestId)
      return {interactionId: interaction.id, executionId: interaction.executionId!}
    } catch (error) {
      if (error instanceof UIRefusal) return {refused: error.message}
      throw error
    }
  }

  async #inspect(source: SurfaceReference, id: string): Promise<Json> {
    const interaction = await this.surfaces.interaction(source, id)
    return {interactionId: id, executionId: interaction.executionId!, outcome: this.#machine.inspect(interaction.executionId!).outcome}
  }

  async mount(source: SurfaceReference, mount: string): Promise<string> {
    const publication = await this.surfaces.resolve(source)
    const head = (await this.surfaces.list()).find(item => item.surface === source.surface)
    if (!head?.active || head.revision !== source.revision) throw new UIRefusal('Historical UI is inert; open the current revision in Resources')
    if (this.#closed) throw new UIRefusal('UI host is closed')
    const key = address([source, mount])
    let view = this.#views.get(key)
    if (!view) {
      if (this.#views.size >= 16) throw new UIRefusal('UI view capacity reached')
      const opening = (async () => {
        const files = await this.#files(publication.document)
        const site = new Site({...files,
          clientScript: uiClient,
          call: (name, input, requestId) => this.#act(source, name, input ?? null, requestId),
          inspect: id => this.#inspect(source, id),
        })
        try { return {site, url: await site.listen()} } catch (error) { await site.close(); throw error }
      })()
      view = {opening, expiresAt: this.#clock.now() + mountLifetime, lifetime: new AbortController()}
      this.#views.set(key, view)
      const owned = view
      void opening.catch(() => {
        owned.lifetime.abort()
        if (this.#views.get(key) === owned) this.#views.delete(key)
      })
      void this.#expire(source, mount, owned)
    }
    return (await view.opening).url
  }

  renew(source: SurfaceReference, mount: string): void {
    const view = this.#views.get(address([source, mount]))
    if (!view || view.lifetime.signal.aborted || view.expiresAt <= this.#clock.now()) throw new UIRefusal('UI mount expired; explicitly reopen the interface')
    view.expiresAt = this.#clock.now() + mountLifetime
  }

  async #expire(source: SurfaceReference, mount: string, view: Mount): Promise<void> {
    try {
      while (!view.lifetime.signal.aborted) {
        await this.#clock.wait(Math.max(1, view.expiresAt - this.#clock.now()), view.lifetime.signal)
        if (view.lifetime.signal.aborted || this.#views.get(address([source, mount])) !== view) return
        if (view.expiresAt <= this.#clock.now()) { await this.unmount(source, mount); return }
      }
    } catch { /* Unmount/host close cancels this disposable listener's lease. */ }
  }

  async unmount(source: SurfaceReference, mount: string): Promise<void> {
    const key = address([source, mount]), view = this.#views.get(key)
    if (!view) return
    // Delete only after closing; a concurrent retry must not overlap listeners.
    view.lifetime.abort()
    const opened = await view.opening.catch(() => undefined)
    await opened?.site.close()
    if (this.#views.get(key) === view) this.#views.delete(key)
  }

  async close(): Promise<void> {
    this.#closed = true
    await Promise.all([...this.#views.values()].map(async view => { view.lifetime.abort(); const opened = await view.opening.catch(() => undefined); await opened?.site.close() }))
    this.#views.clear()
  }
}
