import { stateTools } from '../machine/state.ts'
import type { Machine } from '../machine/machine.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateInput, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { Memory, reference, references, isReference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { Surfaces, UIRefusal, type Publication, type UIAction } from '../machine/ui/surfaces.ts'
import { readPresentation, readSurface, type SurfaceReference } from '../machine/ui/content.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { readComposition } from '../routines/build.ts'
import { buildResources, readResources, type ResourceContent, type Resource as ContentResource } from '../routines/resources.ts'
import { htmlRenderer, type UIRenderer } from './ui-renderers.ts'
import { Site } from '../server/site.ts'
import { uiClient } from '../server/ui-client.ts'
import type { Resource } from '../server/resource.ts'
import { actionSchema, bindInterfaceActions, readInterfaces } from '../routines/interfaces.ts'
import {UIActions, type ToolAction} from './ui-actions.ts'
import {MediaType} from '../utils/media-type.ts'

const sourceSchema = {type: 'object', properties: {surface: {type: 'string'}, revision: {type: 'integer'}}, required: ['surface', 'revision'], additionalProperties: false} as const
const resourceSchema = {type:'array',items:{type:'object',properties:{uri:{type:'string'},mimeType:{type:'string'},text:{type:'string'},blob:{type:'string'}},required:['uri','mimeType'],additionalProperties:false}} as const
const publicationActionSchema = {...actionSchema,properties:{...actionSchema.properties,tool:{type:'string' as const},root:{type:'string' as const}},required:['name','uses','limits']}
const publish: ToolDefinition = {name: 'publish_ui', description: 'Publish UI directly from resources [{uri,mimeType,text or base64 blob}], with an exact index URI and format (html by default). No agent build or installation is needed. Optional actions bind an already granted Tool by tool, or an existing finite prepared export by root and entry. Each action declares name, uses and limits. Return the retained reference through present_ui. A prepared root may supply existing packaged resources instead of resources.',
  input: {type: 'object', properties: {title: {type: 'string'}, fallback: {type: 'string'}, root: {type: 'string'}, index: {type: 'string'}, format: {type: 'string'}, previous: sourceSchema,
    resources:resourceSchema,actions: {type: 'array', items: publicationActionSchema}}, required: ['title', 'fallback', 'index', 'actions'], additionalProperties: false}, output: {type: 'object'}}
const present: ToolDefinition = {name:'present_ui', description:'Show an ordered presentation of text and exact published surface references through this call’s output port. Each item is either {text:string} or {surface,revision}. Only current active publications owned by this instance may be shown. The caller must explicitly forward this tool output. Does not create, mount or execute an interface.',
  input:{type:'object',properties:{presentation:{type:'array',items:{type:'object'}}},required:['presentation'],additionalProperties:false},output:{type:'object'}}
const presentationPort = {input:false,output:true,limits:{messages:1,bytes:65536,pending:1}}
const retire: ToolDefinition = {name: 'retire_ui', description: 'Retire an owned UI revision. New actions are refused; accepted work and exact historical content remain.',
  input: sourceSchema, output: {type: 'object'}}
const instanceContext: ToolDefinition = {name: 'get_instance_context', description: 'Read the stable root instance identity of this accepted call. For attached UI actions, returns their explicitly bound instance and source. This is naming/provenance, not a grant to another conversation, files or state. Standalone UI actions have no attached instance.',
  input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'object'}}
const sendInstance: ToolDefinition = {name: 'send_instance_input', description: 'Deliver content to this explicitly bound instance input port. Attached UI actions require publisher access.input: instance. Returns an input receipt, not the agent answer. Resumes the same retained chain when supported; never routes to the selected chat.',
  input: {type: 'object', properties: {content: {}}, required: ['content'], additionalProperties: false}, output: {type: 'object'}}
const revise: ToolDefinition = {name: 'revise_ui', description: 'Replace only the document/title/fallback of the exact UI revision that admitted this action, when its publisher explicitly delegated document access. Preserves recipients, grants, attachment and remaining action allowance. Stale revisions are refused.',
  input: {type: 'object', properties: {source: sourceSchema, root: {type: 'string'}, resources:resourceSchema, index: {type: 'string'}, format: {type: 'string'}, title: {type: 'string'}, fallback: {type: 'string'}},
    required: ['index', 'title', 'fallback'], additionalProperties: false}, output: {type: 'object'}}
type DocumentInput = {root?: string; resources?: readonly {uri:string;mimeType:string;text?:string;blob?:string}[]; index:string;format?:string}
type PublicationInput = DocumentInput & {title: string; fallback: string; previous?: SurfaceReference;
  actions: {name: string; entry?: string; tool?:string; root?:string; uses: number; limits: UIAction['limits']; access?: NonNullable<UIAction['access']>}[]}
type Mount = {opening: Promise<{site: Site; url: string; initial?: Json}>; expiresAt: number; lifetime: AbortController}
const mountLifetime = 90000

// Binds retained UI content and exact capabilities to disposable HTTP views. Neither
// the page nor its URL receives the owner token or arbitrary invocation access.
export class Presentation {
  readonly surfaces: Surfaces
  readonly bindings: readonly Binding[]
  readonly resource: Resource
  readonly #machine: Machine
  readonly #views = new Map<string, Mount>()
  readonly #clock: Clock
  readonly #renderers: ReadonlyMap<string, UIRenderer>
  readonly #actions: UIActions
  #closed = false

  constructor(machine: Machine, clock: Clock, renderers: readonly UIRenderer[] = [htmlRenderer]) {
    if (renderers.some(item => !/^[a-z][a-z0-9.-]{0,63}$/.test(item.format) || !item.version) || new Set(renderers.map(item => item.format)).size !== renderers.length) throw new Error('Invalid or duplicate UI renderer contract')
    this.#renderers = new Map(renderers.map(item => [item.format, Object.freeze({format: item.format, version: item.version, prepare: item.prepare.bind(item)})]))
    if (!machine.state) throw new Error('Presentation requires persistent state')
    this.#machine = machine
    this.#clock = clock
    this.#actions = new UIActions(machine)
    this.surfaces = new Surfaces(machine.state, clock, async interaction => {
      const existing = machine.queries.request(interaction.id)
      if (existing) return existing
      const publication=await this.surfaces.resolve(interaction.source)
      return this.#actions.start(interaction,publication.actions.find(action=>action.name===interaction.action)!)
    })
    const instanceState = stateTools(machine.state, 'instance').map(binding => {
      if (!('tool' in binding)) throw new Error('State binding must be a Tool')
      const definition = binding.tool.definition
      return {...definition, name: definition.name.replace('_state', '_instance_state'),
        description: definition.description.replace('shared persistent state', 'persistent state isolated to this call’s stable instance') + ' No namespace or instance ID is accepted from input. An attached UI action requires explicit access.state: instance.'}
    })
    this.bindings = [publish, present, retire, instanceContext, revise, sendInstance, ...instanceState].map<Binding>(definition => ({id: definition.name,
      version: address({implementation: 'ui-publication-v1', definition}), ...(definition.name === present.name ? {port:presentationPort} : {}), tool: {definition, execute: async (input, call) => {
        validateInput(definition, input)
        call.signal.throwIfAborted()
        try {
          const accepted = await machine.queries.atCall(call.id), caller = machine.inspect(accepted.id)
          const receipt = caller.calls.find(item => item.id === call.id)
          if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id !== definition.name) throw new UIRefusal('UI publication requires an active admitted call')
          const owner = machine.queries.first(caller.rootId)
          if (definition.name === present.name) {
            let presentation
            try { presentation = readPresentation(input as Json) }
            catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid presentation') }
            if (!presentation || !call.port || !receipt.output) throw new UIRefusal('Presentation requires an explicitly connected output port')
            for (const item of presentation.presentation) if (!('text' in item)) {
              const publication = await this.surfaces.resolve(item), head = await this.surfaces.head(item)
              if (publication.owner !== owner || !head?.active || head.revision !== item.revision) throw new UIRefusal('Presentation requires a current publication owned by this instance')
            }
            await call.port.emit({id:call.id,kind:'message',content:presentation})
            return {isError:false,content:{shown:true}}
          }
          if (definition.name === instanceContext.name || definition.name.endsWith('_instance_state') || definition.name === revise.name || definition.name === sendInstance.name) {
            const root = machine.inspect(owner)
            const context = root.requestId?.startsWith('ui:') ? await this.surfaces.context(root.requestId) : undefined
            if (root.requestId?.startsWith('ui:') && (!context || context.interaction.target !== root.target.id)) throw new UIRefusal('UI action context is unavailable')
            const action = context?.publication.actions.find(action => action.name === context.interaction.action)
            if (definition.name === revise.name) {
              const args = input as DocumentInput & {source?: SurfaceReference; title: string; fallback: string}
              if (!context || action?.access?.publication !== 'document' || args.source !== undefined && address(args.source) !== address(context.interaction.source)
                || !context.publication.active) throw new UIRefusal('This action has no document authority for this source')
              const memory=new Memory(), document=await this.#prepareDocument(args,memory)
              await this.#retain(memory,document)
              const previous = context.publication
              const result = await this.surfaces.publish(previous.owner, call.id, {...previous, document, title: args.title, fallback: args.fallback,
                allowanceRevision: previous.allowanceRevision ?? previous.revision}, context.interaction.source, call.signal)
              return {isError: false, content: {surface: result.surface, revision: result.revision}}
            }
            const instanceId = context ? context.publication.instanceId : owner
            if (!instanceId) throw new UIRefusal('This UI action has no attached instance')
            if (definition.name === sendInstance.name) {
              if (context && action?.access?.input !== 'instance') throw new UIRefusal('This action has no instance input authority')
              const receipt = await machine.sendInstance(instanceId, {id: `ui-input:${address(call.id).slice(7)}`, content: (input as {content: Json}).content},
                context?.interaction.limits ?? root.limits, call.signal)
              return {isError: false, content: receipt}
            }
            if (definition.name === instanceContext.name) return {isError: false, content: {instanceId, ...(context ? {source: context.interaction.source} : {})}}
            if (context && action?.access?.state !== 'instance') throw new UIRefusal('This action has no instance state authority')
            const binding = stateTools(machine.state!, `instance:${address(instanceId).slice(7)}`).find(item => item.id === definition.name.replace('_instance_state', '_state'))!
            if (!('tool' in binding)) throw new Error('State binding must be a Tool')
            return binding.tool.execute(input, call)
          }
          let result: Publication
          if (definition.name === retire.name) {
            const source = readSurface(input), previous = await this.surfaces.resolve(source)
            if (previous.owner !== owner) throw new UIRefusal('Surface is outside this agent instance')
            result = await this.surfaces.publish(owner, call.id, {...previous, active: false}, source, call.signal)
          } else {
            const args = input as PublicationInput, memory=new Memory()
            let actions: readonly UIAction[]
            try { actions = args.actions.map(item=>{
              if (item.tool !== undefined) {
                if (item.entry !== undefined || item.root !== undefined) throw new UIRefusal('Choose a Tool or a prepared export for each UI action')
                return this.#actions.bind(item as ToolAction,caller.permissions,memory)
              }
              const root=item.root ?? args.root
              if (!root || !item.entry) throw new UIRefusal('UI action requires an already granted Tool or an existing prepared root and entry')
              return bindInterfaceActions(root,this.#installed(root),[{name:item.name,entry:item.entry,uses:item.uses,limits:item.limits,...(item.access ? {access:item.access} : {})}],caller.permissions)[0]!
            }) }
            catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid UI actions') }
            if (actions.some(action => action.access?.input) && !machine.inspect(owner).target.port?.input) throw new UIRefusal('UI input access requires a publishing instance with an input port')
            const document = await this.#prepareDocument(args,memory)
            // Admission retains only UI content and exact capability descriptors.
            // No native compilation, preparation or installation occurs here.
            await this.#retain(memory,{document,actions})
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
      }}})).concat(this.#actions.binding)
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
        if (isObject(value) && ['read_draft', 'write_draft', 'interactions'].includes(String(value.operation))) {
          const fields = value.operation === 'interactions' ? ['after'] : value.operation === 'write_draft' ? ['name', 'version', 'value'] : ['name']
          if (!hasKeys(value, ['operation', 'machineId', 'generation', 'source', ...fields]) || value.machineId !== machine.id || value.generation !== machine.generation) throw new UIRefusal('UI machine identity or generation changed')
          const source = readSurface(value.source)
          if (value.operation === 'interactions') {
            if (typeof value.after !== 'string') throw new UIRefusal('Invalid interaction cursor')
            const page = await this.surfaces.interactions(source, value.after)
            return {...page, items: page.items.map(item => ({interactionId: item.id, action: item.action, input: item.input, ...(item.executionId ? {executionId: item.executionId} : {})}))}
          }
          if (typeof value.name !== 'string') throw new UIRefusal('Invalid draft name')
          if (value.operation === 'write_draft' && (!Number.isSafeInteger(value.version) || Number(value.version) < 0)) throw new UIRefusal('Invalid draft version')
          return this.surfaces.draft(source, value.name, value.operation === 'write_draft' ? {version: Number(value.version), value: value.value as Json} : undefined, signal)
        }
        if (isObject(value) && value.operation === 'renew_actions') {
          if (!hasKeys(value, ['operation', 'source', 'requestId']) || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new UIRefusal('Invalid action renewal')
          const source = readSurface(value.source), previous = await this.surfaces.resolve(source)
          if (!previous.active) throw new UIRefusal('Retired publications cannot renew actions')
          const {allowanceRevision: _, ...definition} = previous
          const next = await this.surfaces.publish(previous.owner, `renew:${value.requestId}`, definition, source, signal)
          return {surface: next.surface, revision: next.revision}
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
        const head = await this.surfaces.head(source)
        return {...summary(publication), current: head.revision === source.revision && head.active,
          ...(value.operation === 'mount' ? await this.#mount(source, value.mount as string) : {})}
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
        available: found.available && this.#renderers.has(offer.format), ...(!this.#renderers.has(offer.format) ? {reason: `UI renderer is unavailable: ${offer.format}`} : found.reason ? {reason: found.reason} : {})}))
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
          target: initial.target.id, available: found.available && this.#renderers.has(offer.format), ...(!this.#renderers.has(offer.format) ? {reason: `UI renderer is unavailable: ${offer.format}`} : found.reason ? {reason: found.reason} : {})}))
    }))
    return groups.flat()
  }

  // Owner API: selecting an already prepared interface grants only its recorded
  // handlers. No routine or agent instance is fabricated just to open graphics.
  async launch(root: string, name: string, requestId: string, signal?: AbortSignal, instanceId?: string): Promise<SurfaceReference> {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new UIRefusal('Invalid interface launch identity')
    const owner = `interface:${address(instanceId === undefined ? [root, name, requestId] : [root, name, requestId, instanceId]).slice(7)}`
    const prior = await this.surfaces.published(owner, 'launch')
    if (prior) { const current = await this.surfaces.head({surface: prior.surface, revision: prior.revision}); return {surface: current.surface, revision: current.revision} }
    const installation = this.#installed(root), {interfaces} = await this.#declared(root)
    const offer = interfaces.find(item => item.name === name)
    if (!offer) throw new UIRefusal('Unknown declared interface')
    if ((offer.scope === 'instance') !== (instanceId !== undefined)) throw new UIRefusal('This interface requires its declared instance scope')
    if (instanceId !== undefined) {
      const initial = this.#instance(instanceId), target = installation.exports.find(entry => entry.name === offer.entry)?.target
      if (target !== initial.target.id || !installation.bindings.some(binding => binding.id === target && binding.version === initial.target.version)) throw new UIRefusal('Interface does not belong to this exact instance binding')
    }
    const document = this.#document(root, offer.index, offer.format)
    const actions = bindInterfaceActions(root, installation, offer.actions, installation.permissions)
    if (actions.some(action => action.access?.input) && (!instanceId || !this.#instance(instanceId).target.port?.input)) throw new UIRefusal('Interface input access requires an attached input port')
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

  #document(root: string, index: string, format = 'html'): Publication['document'] {
    const renderer = this.#renderers.get(format)
    if (!renderer) throw new UIRefusal(`UI renderer is unavailable: ${format}`)
    return {format, content: {root: reference(root), index, ...(format === 'html' && renderer.version === 'html-v1' ? {} : {renderer: renderer.version})}}
  }

  async #retain(memory: Memory, value: Json) {
    const added=references(value).filter(ref=>memory.has(ref)).map(reference)
    if (added.length) await this.#machine.admit(exportBundle(memory,memory.put(added)))
  }

  async #prepareDocument(input: DocumentInput, memory: Memory): Promise<Publication['document']> {
    if ((input.root === undefined) === (input.resources === undefined)) throw new UIRefusal('Supply UI resources directly or one existing prepared resource root')
    if (input.root !== undefined) {
      const document=this.#document(input.root,input.index,input.format)
      await this.#files(document)
      return document
    }
    const format=input.format ?? 'html', renderer=this.#renderers.get(format)
    if (!renderer) throw new UIRefusal('UI renderer is unavailable: '+format)
    try {
      const resources: ResourceContent[]=input.resources!.map(item=>{
        if ((item.text === undefined)===(item.blob === undefined)) throw new Error('Each UI resource requires exactly one text or base64 blob')
        const media=new MediaType(item.mimeType)
        if (item.text !== undefined && media.parameters.charset && media.parameters.charset.toLowerCase()!=='utf-8') throw new Error('UI resource text requires UTF-8')
        return {uri:item.uri,mimeType:item.mimeType,blob:item.blob ?? Buffer.from(item.text!,'utf8').toString('base64')}
      })
      const retained=buildResources(memory,resources)
      await renderer.prepare(resources,input.index)
      return {format,content:{resources:reference(memory.put(retained as Json)),index:input.index,renderer:renderer.version}}
    } catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid UI document') }
  }

  async #files(document: Publication['document']) {
    const value = document.content, renderer = this.#renderers.get(document.format)
    const direct=isObject(value) && value.resources !== undefined, key=direct ? 'resources' : 'root'
    if (!renderer || !isObject(value) || !hasKeys(value, [key, 'index', ...(value.renderer === undefined ? [] : ['renderer'])])
      || !isReference(value[key]!) || typeof value.index !== 'string'
      || (value.renderer ?? (document.format === 'html' ? 'html-v1' : undefined)) !== renderer.version) throw new UIRefusal('UI renderer contract is unavailable or changed')
    const root=(value[key] as {$ref:string}).$ref
    const graph = importBundle(await this.#machine.export(direct ? root : this.#installed(root).composition.$ref))
    const read = (ref: string) => graph.memory.get(ref)
    const resources=direct ? read(graph.root) as readonly ContentResource[] : readComposition(read,graph.root).definition.resources ?? []
    try { return await renderer.prepare(readResources(read,resources), value.index) }
    catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid UI resources') }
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
    return (await this.#mount(source, mount)).url
  }

  async #mount(source: SurfaceReference, mount: string): Promise<{url: string; initial?: Json}> {
    const publication = await this.surfaces.resolve(source)
    const head = await this.surfaces.head(source)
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
        try { return {site, url: await site.listen(), ...(files.initial === undefined ? {} : {initial: files.initial})} } catch (error) { await site.close(); throw error }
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
    const {url, initial} = await view.opening
    return {url, ...(initial === undefined ? {} : {initial})}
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
