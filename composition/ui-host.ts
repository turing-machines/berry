import {bindInterfaceActions} from './ui-actions.ts'
import type {SessionScope} from './session.ts'
import type {ExecutionView} from '../machine/control/execution.ts'
import type {Target} from '../machine/control/call.ts'
import type { Machine } from '../machine/machine.ts'
import {retainedExports} from '../machine/installations.ts'
import {targetOf,type Binding} from '../machine/control/step.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateInput, type ToolDefinition } from '../machine/control/tool-definition.ts'
import { address, immutable, type Json } from '../machine/memory/value.ts'
import { Memory, reference, references, isReference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { Surfaces, UIRefusal, type Publication, type UIAction } from '../machine/ui/surfaces.ts'
import { readSurface, type SurfaceReference } from '../machine/ui/content.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { readContentResources, type ContentResourceData } from '../machine/content-resources.ts'
import { htmlRenderer, type UIRenderer } from './ui-renderers.ts'
import { Site } from '../server/site.ts'
import { uiClient, uiContext } from '../server/ui-client.ts'
import type { HostChannel } from '../server/channel.ts'
import { actionSchema, type InterfaceOffer } from '../machine/interfaces.ts'
import {UIActions, type ToolAction} from './ui-actions.ts'
import {UIInputs} from './ui-input.ts'
import {uiCatalogContent} from './ui-catalogs.ts'
import {UIResponses} from './ui-responses.ts'
import {threadEvents} from './ag-ui.ts'
import {executionEvidence} from '../machine/agents.ts'

const sourceSchema = {type: 'object', properties: {surface: {type: 'string'}, revision: {type: 'integer'}}, required: ['surface', 'revision'], additionalProperties: false} as const
const preparedRootSchema = {type:'string',description:"Exact prepared composition containing this action handler. An computer.retain_directory snapshot is not a prepared composition. UI documents themselves do not require a composition."} as const
const publicationActionSchema = {...actionSchema,properties:{...actionSchema.properties,tool:{type:'string' as const,description:'Already granted Tool. Its action limits require at least calls:1 and steps:2 for dispatch and completion.'},root:preparedRootSchema},required:['name','uses','limits']}
const show: ToolDefinition = immutable({name:"machine.ui.publish", description:'Display a UI document in this conversation. Supply an installed format, its structured document, title, fallback and optional actions. No resource files, publication call or agent build. Output must be explicitly connected. Returns the retained source after emission, not proof of rendering. previous replaces an exact owned revision.',
  input:{type:'object',properties:{format:{type:'string'},document:{},title:{type:'string'},fallback:{type:'string'},actions:{type:'array',items:publicationActionSchema},previous:sourceSchema},required:['format','document','title','fallback'],additionalProperties:false},
  output:sourceSchema})
const outputPort = {input:false,output:true,limits:{messages:1,bytes:65536,pending:1}}
const unpublish: ToolDefinition = immutable({name: "machine.ui.unpublish", description: 'Unpublish an owned UI revision. New actions are refused; accepted work and exact historical content remain.',
  input: sourceSchema, output: {type: 'object'}})
const inspect: ToolDefinition = immutable({name: "machine.ui.inspect", description: "Read this thread’s retained UI publications and accepted user actions without rendering, submitting, retrying or starting inference. With no source, lists current publications; with an exact source, reads its document and action input/results. after and limit page the corresponding list. Observations are bounded and marked when truncated. Local unsent edits are not accepted actions; publication is not proof of rendering. owned:true permits machine.ui.publish(previous:source); attached interfaces keep their original owner.",
  input: {type: 'object', properties: {source: sourceSchema,
    after: {type: 'string'}, limit: {type: 'integer', minimum: 1, maximum: 8}}, additionalProperties: false},
  output: {type: 'object'}})
const publicationSummary = (p: Publication) => ({surface: p.surface, revision: p.revision, title: p.title, fallback: p.fallback, active: p.active, format: p.document.format,
  ...(p.threadId ? {threadId: p.threadId} : {})})
// An observation identity is data, not a Content edge: decoded documents and
// outcome envelopes need not themselves be retained graph nodes.
const uiObservation = (value: Json, limit: number) => {
  const {value: identity, ...shown} = executionEvidence(value,limit)
  return {identity: identity.$ref, ...shown}
}
const send: ToolDefinition = immutable({name: "machine.ui.send", visibility: 'contextual', description: 'Deliver the user\'s submitted content to the thread that published this UI action. Requires publisher access.input: thread. Returns an input receipt, not the agent answer. Resumes the same retained thread when supported; never routes to the selected chat.',
  input: {type: 'object', properties: {content: {}}, required: ['content'], additionalProperties: false}, output: {type: 'object'}})
const update: ToolDefinition = immutable({name: "machine.ui.update", visibility: 'contextual', description: 'Replace only the document/title/fallback of the exact UI revision that admitted this action, when its publisher explicitly delegated document access. Preserves recipients, grants, attachment and remaining action allowance. Stale revisions are refused.',
  input: {type: 'object', properties: {source: sourceSchema, document:{}, format: {type: 'string'}, title: {type: 'string'}, fallback: {type: 'string'}},
    required: ['format', 'document', 'title', 'fallback'], additionalProperties: false}, output: sourceSchema})
type DocumentInput = {format:string;document:Json}
type PublicationInput = DocumentInput & {title:string;fallback:string;previous?:SurfaceReference;
  actions?: {name:string;entry?:string;tool?:string;root?:string;uses:number;limits:UIAction['limits'];access?:NonNullable<UIAction['access']>}[]}
type Mount = {opening: Promise<{site: Site; url: string; initial?: Json}>; expiresAt: number; lifetime: AbortController}
const mountLeaseMs = 90000

// Binds retained UI content and exact capabilities to disposable HTTP views. Neither
// the page nor its URL receives the owner token or arbitrary invocation access.
export class UIHost {
  readonly surfaces: Surfaces
  readonly bindings: readonly Binding[]
  readonly retainedBindings: readonly Binding[]
  readonly sessionScope: SessionScope
  readonly resource: HostChannel
  readonly #machine: Machine
  readonly #mounts = new Map<string, Mount>()
  readonly #previews = new Map<string,Promise<{site:Site;url:string}>>()
  readonly #clock: Clock
  readonly #renderers: ReadonlyMap<string, UIRenderer>
  readonly #versions = new Map<string, UIRenderer>()
  readonly #contracts = new Map<string, ReadonlyMap<string,UIRenderer>>()
  readonly #actions: UIActions
  readonly #inputs: UIInputs
  #closed = false

  // A session that ended retires what its threads published, as an explicit
  // unpublish does: it stays readable and refuses new actions.
  async #retire(callId: string): Promise<void> {
    const execution = this.#machine.queries.owner(callId)
    if (execution === undefined) return
    const owner = this.#machine.queries.thread(execution), published = await this.surfaces.published(owner, callId)
    if (!published) return
    const head = await this.surfaces.head({surface: published.surface, revision: published.revision})
    if (head.active && head.owner === owner)
      await this.surfaces.publish(owner, `retire:${address(callId).slice(7)}`, {...head, active: false}, {surface: head.surface, revision: head.revision})
  }

  constructor(machine: Machine, clock: Clock, renderers: readonly UIRenderer[] = [htmlRenderer], captured: readonly (readonly UIRenderer[])[] = []) {
    const profiles=[renderers,...captured].map(items=>{
      if (items.some(item => item.format === 'input' || !/^[a-z][a-z0-9.-]{0,63}$/.test(item.format) || !item.version) || new Set(items.map(item => item.format)).size !== items.length) throw new Error('Invalid, reserved or duplicate UI renderer contract')
      const selected=new Map(items.map(item=>[item.format,Object.freeze({format:item.format,version:item.version,prepare:item.prepare.bind(item),
        ...(item.content?{content:item.content.bind(item)}:{}),
        ...(item.snapshot?{snapshot:item.snapshot.bind(item)}:{}),
        ...(item.response?{response:Object.freeze({...item.response})}:{}),...(item.document?{document:Object.freeze({...item.document})}:{})})]))
      for(const item of selected.values())this.#versions.set(item.format+':'+item.version,item)
      const content=uiCatalogContent(items)
      const index=content.get(content.root) as {formats:{format:string;catalogs:{content:{$ref:string}}[]}[]}
      const guides=index.formats.flatMap(format=>format.catalogs.map(catalog=>`${format.format}: load({from:"${catalog.content.$ref}"})`)).join('; ')
      const definition={...show,description:show.description+' This grant also enables the installed inline response contract; json-render specs can be returned directly without calling this Tool. Read ONE selected catalog guide (includes component schemas): '+guides+'. Optional full format index: '+content.root}
      return {selected,content,definition}
    })
    const current=profiles[0]!
    this.#renderers=current.selected
    if (!machine.state) throw new Error('UIHost requires persistent state')
    this.#machine = machine
    this.#clock = clock
    this.#actions = new UIActions(machine)
    this.surfaces = new Surfaces(machine.state, clock, async interaction => {
      const existing = machine.queries.request(interaction.id)
      if (existing) return existing
      const publication=await this.surfaces.resolve(interaction.source)
      return this.#actions.start(interaction,publication.actions.find(action=>action.name===interaction.action)!)
    })
    this.#inputs = new UIInputs(machine, this.surfaces, this.#actions, clock)
    // Preserve accepted binding identities while the implementation owner moves.
    this.sessionScope = Object.freeze({version: 'ui-publication-v1', resolve: async (root, access) => {
      try {
        const context = await this.#actionContext(root)
        if (!context) return undefined
        if (!context.publication.threadId) throw new UIRefusal('This UI action has no attached thread')
        const action = context.publication.actions.find(action => action.name === context.interaction.action)
        if (access === 'state' && action?.access?.state !== 'session') throw new UIRefusal('This action has no session state authority')
        return {sessionId: machine.queries.session(context.publication.threadId), source: context.interaction.source}
      } catch (error) {
        if (error instanceof UIRefusal) return {error: error.message}
        throw error
      }
    }})
    const bind = (definition:ToolDefinition, profile= current):Binding => ({id: definition.name,
      version: address({implementation: 'ui-publication-v1', definition}), ...(definition.name === show.name ? {port:outputPort} : {}), tool: {definition, ...(definition.name===show.name ? {content:{root:profile.content.root,get:profile.content.get.bind(profile.content),
        retained:profiles.filter(candidate=>candidate!==profile).map(candidate=>candidate.content)}, release: (callId: string) => this.#retire(callId)} : {}), execute: async (input, call) => {
        validateInput(definition, input)
        call.signal.throwIfAborted()
        try {
          const accepted = await machine.queries.atCall(call.id), caller = machine.inspect(accepted.id)
          const receipt = caller.calls.find(item => item.id === call.id)
          if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id !== definition.name) throw new UIRefusal('UI publication requires an active admitted call')
          const owner = machine.queries.thread(caller.id)
          if (definition.name === inspect.name) return {isError: false, content: await this.#observe(owner, input as {source?: SurfaceReference; after?: string; limit?: number})}
          if (definition.name === show.name) {
            if (!call.port || !receipt.output) throw new UIRefusal('UI output requires an explicitly connected output port')
            const result=await this.#publish(owner,caller.rootId,call.id,input as PublicationInput,accepted.position?.permissions ?? accepted.permissions,call.signal,profile.selected.get((input as PublicationInput).format))
            const source={surface:result.surface,revision:result.revision}
            await call.port.emit({id:call.id,kind:'message',content:{presentation:[{...source,format:result.document.format}]}})
            return {isError:false,content:source}
          }
          if (definition.name === update.name || definition.name === send.name) {
            const root = machine.inspect(owner)
            const context = await this.#actionContext(root)
            const action = context?.publication.actions.find(action => action.name === context.interaction.action)
            if (definition.name === update.name) {
              const args = input as DocumentInput & {source?: SurfaceReference; title: string; fallback: string}
              if (!context || action?.access?.publication !== 'document' || args.source !== undefined && address(args.source) !== address(context.interaction.source)
                || !context.publication.active) throw new UIRefusal('This action has no document authority for this source')
              if (context.publication.document.format === 'input') throw new UIRefusal('Input requests are immutable; publish a new question')
              const document=await this.#prepareDocument(args,context.publication.actions,args.format===context.publication.document.format?this.#renderer(context.publication.document):this.#renderers.get(args.format))
              const previous = context.publication
              const result = await this.surfaces.publish(previous.owner, call.id, {...previous, document, title: args.title, fallback: args.fallback,
                allowanceRevision: previous.allowanceRevision ?? previous.revision}, context.interaction.source, call.signal)
              return {isError: false, content: {surface: result.surface, revision: result.revision}}
            }
            // Only a UI action carries the user's content; it goes to the thread that published it.
            if (!context?.publication.threadId) throw new UIRefusal('machine.ui.send is bound by a published UI action, not called directly')
            if (action?.access?.input !== 'thread') throw new UIRefusal('This action has no thread input authority')
            const receipt = await this.#actions.sendInput(context.publication, {id: `ui-input:${address(call.id).slice(7)}`, content: (input as {content: Json}).content,
              source: {execution: caller.id, thread: owner, call: call.id, surface: context.publication.surface},
              correlation: context.interaction.id}, context.interaction.limits, call.signal)
            return {isError: false, content: receipt}
          }
          let result: Publication
          if (definition.name === unpublish.name) {
            const source = readSurface(input), previous = await this.surfaces.resolve(source)
            if (previous.owner !== owner) throw new UIRefusal('Surface is outside this thread')
            result = await this.surfaces.publish(owner, call.id, {...previous, active: false}, source, call.signal)
          } else throw new UIRefusal('Unknown UI operation')
          return {isError: false, content: {surface: result.surface, revision: result.revision}}
        } catch (error) {
          if (error instanceof UIRefusal) return {isError: true, content: {error: error.message}}
          throw error
        }
    }}})
    const catalogBindings=profiles.map(profile=>{
      const binding=bind(profile.definition,profile)
      this.#contracts.set(address(targetOf(binding)),profile.selected)
      return binding
    })
    this.bindings=[catalogBindings[0]!,...([inspect,unpublish,update,send].map(definition=>bind(definition))),this.#actions.binding,...this.#inputs.bindings]
    this.retainedBindings=catalogBindings.slice(1)
    const responses=new UIResponses(machine,catalogBindings.map(targetOf),(owner,requestId)=>this.surfaces.published(owner,requestId))
    let pending: readonly {id: string; error: string}[] = []
    this.resource = {name: 'ui', open: async () => { pending = await this.surfaces.recover() }, close: () => this.close(),
      read: async () => ({items: (await this.surfaces.list()).map(publicationSummary), offers: await this.offers(),
        pending: (await this.surfaces.pending()).map(item => ({id: item.id, source: item.source,
          error: pending.find(previous => previous.id === item.id)?.error ?? 'Action admission acknowledgement is unresolved'}))}),
      send: async (value, signal) => {
        signal.throwIfAborted()
        value = immutable(value)
        if(isObject(value) && value.operation==='preview_template' && hasKeys(value,['operation','format',...(value.renderer===undefined?[]:['renderer'])]) && typeof value.format==='string'){
          const renderer=value.renderer===undefined?this.#renderers.get(value.format):this.#versions.get(value.format+':'+String(value.renderer))
          if(!renderer?.response)throw new UIRefusal('Inline UI renderer is not installed')
          if(this.#closed)throw new UIRefusal('UI host is closed')
          const previewKey=renderer.format+':'+renderer.version
          let preview=this.#previews.get(previewKey)
          if(!preview){
            const site=new Site({...renderer.response.preview(),policy:'embedded',clientScript:uiContext,
              call:async()=>{throw new UIRefusal('Previews cannot invoke actions')},inspect:()=>{throw new UIRefusal('Previews have no action receipts')}})
            preview=site.listen().then(url=>({site,url}),async error=>{await site.close();throw error})
            this.#previews.set(previewKey,preview)
          }
          return {url:(await preview).url}
        }
        if(isObject(value) && value.operation==='response' && hasKeys(value,['operation','format','executionId','recordId']) && typeof value.format==='string'
          && typeof value.executionId==='string' && typeof value.recordId==='string'){
          const response=await responses.read({executionId:value.executionId,recordId:value.recordId})
          if('shown' in response)return {before:'',after:'',complete:true,source:response.shown}
          const format=response.presentation?.format??value.format
          const captured=response.available?this.#contracts.get(address(response.capability))?.get(format):undefined
          // A response is a record: what it showed stays readable after an update.
          // A presentation is drawn by the catalog its document names, which is
          // retained; one no catalog can draw shows nothing, never an error.
          if(response.presentation){
            const document=response.presentation.document
            const renderer=captured??(isObject(document) && typeof document.catalogVersion==='string'
              ? this.#versions.get(format+':'+document.catalogVersion) : undefined)
            if(!renderer)return {before:'',after:'',complete:true}
            const publication=await this.#publish(response.owner,response.inputExecutionId,response.id,response.presentation,response.permissions,signal,renderer)
            return {before:'',after:'',complete:true,source:{surface:publication.surface,revision:publication.revision}}
          }
          const renderer=captured??this.#renderers.get(format)
          const parsed=renderer?.response?.read(response.text,response.complete && response.available)
          if(!renderer || !parsed)return {before:response.text,after:'',complete:response.complete}
          const prose={before:parsed.before,after:parsed.after}
          // An inline interface that cannot run again, because its renderer or
          // an action's Tool changed, is shown as it was, without controls.
          const shown={...prose,complete:response.complete,renderer:renderer.version,...(parsed.preview?{spec:parsed.preview}:{})}
          if(!response.available || !response.complete)return shown
          const named=parsed.actions??[]
          const actions=named.flatMap(name=>{
            const target=response.targets.find(item=>item.kind==='tool' && (item.id===name || item.definition.name===name))
            return target && machine.hasTarget(target) ? [{name,tool:target.id,uses:1,limits:{calls:1,steps:2,concurrency:1,timeout:30000},
              ...(["machine.session.state.read","machine.session.state.write"].includes(name)?{access:{state:'session' as const}}:name==="machine.ui.send"?{access:{input:'thread' as const}}:{})}] : []
          })
          if(parsed.document===undefined || actions.length!==named.length)return shown
          const publication=await this.#publish(response.owner,response.inputExecutionId,response.id,{format:value.format,document:parsed.document,
            title:parsed.title ?? 'Generated interface',fallback:parsed.before.slice(0,512) || 'Generated component interface',actions},response.permissions,signal,renderer,response.targets)
          return {...prose,complete:true,source:{surface:publication.surface,revision:publication.revision}}
        }
        if (isObject(value) && value.operation === 'offers' && hasKeys(value, ['operation', 'sessionId']) && typeof value.sessionId === 'string') {
          return {items: await this.sessionOffers(value.sessionId)}
        }
        if (isObject(value) && value.operation === 'ag_ui') {
          if (!hasKeys(value, ['operation', 'machineId', 'generation', 'source'], ['executionId', 'after'])
            || value.machineId !== machine.id || value.generation !== machine.generation) throw new UIRefusal('UI machine identity or generation changed')
          if (value.executionId !== undefined && typeof value.executionId !== 'string'
            || value.after !== undefined && (!Number.isSafeInteger(value.after) || Number(value.after) < 0)) throw new UIRefusal('Invalid AG-UI observation cursor')
          const source = readSurface(value.source), publication = await this.surfaces.resolve(source), head = await this.surfaces.head(source)
          if (publication.events !== 'ag-ui' || !publication.threadId || !head.active || head.revision !== source.revision)
            throw new UIRefusal('This publication has no current AG-UI observation authority')
          return threadEvents(machine, publication.threadId, value.executionId as string | undefined, Number(value.after ?? 0), signal)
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
          if (previous.document.format === 'input') throw new UIRefusal('An input request accepts one answer; publish a new question')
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
          if (!hasKeys(value, ['operation', 'root', 'name', 'requestId', ...(value.sessionId === undefined ? [] : ['sessionId'])]) || typeof value.root !== 'string' || typeof value.name !== 'string'
            || value.sessionId !== undefined && typeof value.sessionId !== 'string'
            || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.requestId)) throw new UIRefusal('Invalid interface launch')
          return this.launch(value.root, value.name, value.requestId, signal, value.sessionId as string | undefined)
        }
        if (!isObject(value) || !['resolve', 'mount', 'unmount', 'renew'].includes(String(value.operation))
          || !hasKeys(value, value.operation === 'resolve' ? ['operation', 'source'] : ['operation', 'source', 'mount'])) throw new UIRefusal('Unknown UI operation')
        const source = readSurface(value.source), publication = await this.surfaces.resolve(source)
        if (value.operation !== 'resolve' && (typeof value.mount !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(value.mount))) throw new UIRefusal('Invalid mount identity')
        if (value.operation === 'unmount') { await this.unmount(source, value.mount as string); return {closed: true} }
        if (value.operation === 'renew') { this.renew(source, value.mount as string); return {renewed: true} }
        const head = await this.surfaces.head(source)
        const current = head.revision === source.revision && head.active
        // Losing action authority cannot remove immutable content from history.
        const content = publication.actions.length === 0 && this.#renderer(publication.document)?.content
          ? await this.#resources(publication.document).then(({renderer,resources,index})=>renderer.content!(resources,index)) : undefined
        const snapshot = !content && !current && this.#renderer(publication.document)?.snapshot
          ? await this.#resources(publication.document).then(({renderer, resources, index}) =>
            ({spec: renderer.snapshot!(resources, index), renderer: renderer.version})) : undefined
        return {...publicationSummary(publication), current, ...(content ? {content} : {}), ...(snapshot ? {snapshot} : {}),
          passive: publication.document.format === 'json-render' && publication.actions.length === 0,
          ...(publication.document.format === 'input' ? await this.#inputs.view(publication)
            : !content && value.operation === 'mount' ? await this.#mount(source, value.mount as string) : {})}
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
  }

  async #actionContext(root: ExecutionView) {
    if (!root.requestId?.startsWith('ui:')) return undefined
    const context = await this.surfaces.context(root.requestId)
    if (!context || context.interaction.target !== root.target.id) throw new UIRefusal('UI action context is unavailable')
    return context
  }

  async #declared(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found) throw new UIRefusal('Unknown prepared UI root')
    return {found, interfaces: found.description.interfaces ?? []}
  }

  #offer(found:Machine['installations'][number], offer:InterfaceOffer) {
    return {root:found.root,name:offer.name,title:offer.title,fallback:offer.fallback,format:offer.format,
      ...(offer.scope?{scope:offer.scope}:{}),
      ...(offer.entry?{target:found.installation.exports.find(entry=>entry.name===offer.entry)!.target}:{}),
      available:found.available&&this.#renderers.has(offer.format),
      ...(!this.#renderers.has(offer.format)?{reason:`UI renderer is unavailable: ${offer.format}`}:found.reason?{reason:found.reason}:{})}
  }

  async offers() {
    const groups = await Promise.all(this.#machine.selections.filter(selection => selection.preparation !== undefined).map(async selection => {
      const {found, interfaces} = await this.#declared(selection.preparation!)
      return interfaces.map(offer=>({...this.#offer(found,offer),selection}))
    }))
    return groups.flat()
  }

  #session(id: string) {
    const initial = this.#machine.inspect(id)
    if (this.#machine.queries.session(id) !== id) throw new UIRefusal('Attach a session, not a thread, child or continuation')
    return initial
  }

  async sessionOffers(sessionId: string) {
    this.#session(sessionId)
    const current = this.#machine.inspect(this.#machine.queries.latest(sessionId)), origin = this.#machine.executionOrigin(current.id)
    const groups = await Promise.all(retainedExports(this.#machine.installations, {...current, ...(origin === undefined ? {} : {origin})}).map(async ({prepared: found, entry}) => {
      const {interfaces} = await this.#declared(found.root)
      return interfaces.filter(offer => offer.entry === entry.name)
        .map(offer=>({...this.#offer(found,offer),...(offer.scope==='session'?{sessionId}:{})}))
    }))
    return groups.flat()
  }

  // Owner API: selecting an already prepared interface grants only its recorded
  // handlers. No routine or session is fabricated just to open graphics.
  async launch(root: string, name: string, requestId: string, signal?: AbortSignal, sessionId?: string): Promise<SurfaceReference> {
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new UIRefusal('Invalid interface launch identity')
    const owner = `interface:${address(sessionId === undefined ? [root, name, requestId] : [root, name, requestId, sessionId]).slice(7)}`
    const prior = await this.surfaces.published(owner, 'launch')
    if (prior) { const current = await this.surfaces.head({surface: prior.surface, revision: prior.revision}); return {surface: current.surface, revision: current.revision} }
    const installation = this.#installed(root), {interfaces} = await this.#declared(root)
    const offer = interfaces.find(item => item.name === name)
    if (!offer) throw new UIRefusal('Unknown declared interface')
    if ((offer.scope === 'session') !== (sessionId !== undefined)) throw new UIRefusal('This interface requires its declared session scope')
    let inputExecutionId: string | undefined
    if (sessionId !== undefined) {
      this.#session(sessionId)
      const current = this.#machine.inspect(this.#machine.queries.latest(sessionId)), origin = this.#machine.executionOrigin(current.id)
      if (!retainedExports(this.#machine.installations, {...current, ...(origin === undefined ? {} : {origin})}).some(item => item.prepared.root === root && item.entry.name === offer.entry))
        throw new UIRefusal('Interface does not belong to this exact session binding and preparation')
      inputExecutionId = current.id
    }
    const document = this.#document(root, offer.index, offer.format)
    const actions = bindInterfaceActions(this.#machine, root, offer.actions, installation.permissions)
    if (actions.some(action => action.access?.input) && (!sessionId || !this.#session(sessionId).target.port?.input)) throw new UIRefusal('Interface input access requires an attached input port')
    await this.#files(document)
    const publication = await this.surfaces.publish(owner, 'launch', {title: offer.title, fallback: offer.fallback, document, actions, active: true,
      ...(offer.events ? {events: offer.events} : {}),
      ...(sessionId === undefined ? {} : {threadId: sessionId}), ...(inputExecutionId ? {inputExecutionId} : {})}, undefined, signal)
    return {surface: publication.surface, revision: publication.revision}
  }

  #installed(root: string) {
    const found = this.#machine.installations.find(item => item.root === root)
    if (!found?.available) throw new UIRefusal(found?.reason ?? "Unknown prepared UI root. root requires an existing prepared composition; an computer.retain_directory snapshot cannot supply it. Publish newly generated UI using resources instead.")
    return found.installation
  }

  #document(root: string, index: string, format = 'html'): Publication['document'] {
    const renderer = this.#renderers.get(format)
    if (!renderer) throw new UIRefusal(`UI renderer is unavailable: ${format}`)
    return {format, content: {root: reference(root), index, renderer: renderer.version}}
  }

  async #retain(memory: Memory, value: Json) {
    const added=references(value).filter(ref=>memory.has(ref)).map(reference)
    if (added.length) await this.#machine.admit(exportBundle(memory,memory.put(added)))
  }

  async #publish(owner:string, inputExecutionId:string, id:string, args:PublicationInput, permissions:readonly string[], signal:AbortSignal, renderer:UIRenderer|undefined, targets?:readonly Target[]) {
    const memory=new Memory()
    if (args.previous && (await this.surfaces.resolve(args.previous)).document.format === 'input') throw new UIRefusal('Input requests are immutable; publish a new question')
    let actions:readonly UIAction[]
    try { actions=(args.actions??[]).map(item=>{
      if(item.tool!==undefined) {
        if(item.entry!==undefined || item.root!==undefined)throw new UIRefusal('Choose a Tool or a prepared export for each UI action')
        return this.#actions.bind(item as ToolAction,permissions,memory,targets)
      }
      const root=item.root
      if(!root || !item.entry)throw new UIRefusal('UI action requires an already granted Tool or an existing prepared root and entry')
      return bindInterfaceActions(this.#machine,root,[{name:item.name,entry:item.entry,uses:item.uses,limits:item.limits,...(item.access?{access:item.access}:{})}],permissions)[0]!
    }) }catch(error){throw new UIRefusal(error instanceof Error?error.message:'Invalid UI actions')}
    if(actions.some(action=>action.access?.input) && !this.#machine.inspect(owner).target.port?.input)throw new UIRefusal('UI input access requires a publishing thread with an input port')
    const document=await this.#prepareDocument(args,actions,renderer)
    await this.#retain(memory,{document,actions})
    const threadId=args.previous ? (await this.surfaces.resolve(args.previous)).threadId : owner
    return this.surfaces.publish(owner,id,{title:args.title,fallback:args.fallback,document,actions,active:true,
      ...(threadId?{threadId,inputExecutionId}:{})},args.previous,signal)
  }

  async #prepareDocument(input: DocumentInput, actions:readonly UIAction[],renderer:UIRenderer|undefined): Promise<Publication['document']> {
    if(!renderer?.document || renderer.format!==input.format)throw new UIRefusal('UI renderer has no structured document contract: '+input.format)
    try {
      const index='ui://document/index'
      const resources:ContentResourceData[]=[{uri:index,mimeType:renderer.document.mimeType,
        blob:Buffer.from(renderer.document.encode(input.document),'utf8').toString('base64')}]
      const rendered=await renderer.prepare(resources,index)
      if(rendered.actions?.some(name=>!actions.some(action=>action.name===name)))throw new UIRefusal('UI document names an action that is not bound by its publisher')
      return {format:input.format,content:{source:reference(await this.#machine.retain(input.document)),renderer:renderer.version}}
    }catch(error){throw new UIRefusal(error instanceof Error?error.message:'Invalid UI document')}
  }

  #renderer(document:Publication['document']) {
    const value=document.content
    return isObject(value) && typeof value.renderer === 'string' ? this.#versions.get(document.format+':'+value.renderer) : undefined
  }

  async #observe(owner: string, {source, after = '', limit = 4}: {source?: SurfaceReference; after?: string; limit?: number}): Promise<Json> {
    const visible = (publication: Publication) => publication.owner === owner || publication.threadId === owner
    if (!source) {
      if (after && !/^surface:[a-f0-9]{64}$/.test(after)) throw new UIRefusal('Invalid UI publication cursor')
      const all = (await this.surfaces.list()).filter(p => visible(p) && p.surface > after).sort((a,b) => a.surface < b.surface ? -1 : 1)
      const page = all.slice(0,limit)
      return {items: page.map(p => ({...publicationSummary(p), owned: p.owner === owner})), cursor: page.at(-1)?.surface ?? after, more: all.length > limit}
    }
    try {source = readSurface(source)} catch {throw new UIRefusal('Invalid UI surface reference')}
    const publication = await this.surfaces.resolve(source)
    if (!visible(publication)) throw new UIRefusal('Surface is outside this thread')
    const head = await this.surfaces.head(source), actions = await this.surfaces.interactions(source, after, limit)
    const content = publication.document.format === 'input' ? undefined : await this.#resources(publication.document)
    const resource = content?.resources.find(item => item.uri === content.index)
    return {...publicationSummary(publication), owned: publication.owner === owner, current: head.active && head.revision === source.revision,
      document: resource ? {mimeType: resource.mimeType, ...uiObservation(Buffer.from(resource.blob,'base64').toString('utf8'),16384)}
        : {mimeType:'application/json', ...uiObservation(publication.document.content,16384)},
      actions: publication.actions.map(action => ({name: action.name, uses: action.uses})),
      interactions: {...actions, items: await Promise.all(actions.items.map(async item => {
        const outcome = item.executionId ? this.#machine.inspect(item.executionId).outcome : null
        return {id: item.id, action: item.action, input: uiObservation(item.input,2048),
          ...(item.executionId ? {executionId: item.executionId} : {}),
          outcome: outcome ? uiObservation(await this.#machine.outcome(outcome),2048) : null}
      }))}}
  }

  async #resources(document: Publication['document']) {
    const value = document.content, renderer = this.#renderer(document)
    if (!renderer || !isObject(value) || value.renderer !== renderer.version) throw new UIRefusal('UI renderer contract is unavailable or changed')
    if (hasKeys(value, ['renderer', 'source']) && isReference(value.source as Json) && renderer.document) {
      const source = await this.#machine.value((value.source as {$ref: string}).$ref), index = 'ui://document/index'
      const resources: readonly ContentResourceData[] = [{uri: index, mimeType: renderer.document.mimeType,
        blob: Buffer.from(renderer.document.encode(source), 'utf8').toString('base64')}]
      return {renderer, resources, index}
    }
    if (!hasKeys(value, ['index', 'renderer', 'root']) || !isReference(value.root as Json) || typeof value.index !== 'string') throw new UIRefusal('UI renderer contract is unavailable or changed')
    const root=(value.root as {$ref:string}).$ref
    const graph = importBundle(await this.#machine.export(this.#installed(root).composition.$ref))
    const read = (ref: string) => graph.memory.get(ref)
    const resources=this.#machine.installations.find(item => item.root === root)!.description.resources ?? []
    return {renderer, resources: readContentResources(read,resources), index: value.index}
  }

  async #files(document: Publication['document']) {
    const {renderer, resources, index} = await this.#resources(document)
    try { return await renderer.prepare(resources,index) }
    catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid UI resources') }
  }

  async #act(source: SurfaceReference, name: string, input: Json, requestId: string): Promise<Json> {
    try {
      this.#inputs.validate(await this.surfaces.resolve(source), name, input)
      const interaction = await this.surfaces.accept(source, name, input, requestId)
      return {interactionId: interaction.id, executionId: interaction.executionId!}
    } catch (error) {
      if (error instanceof UIRefusal) return {refused: error.message}
      throw error
    }
  }

  async #inspect(source: SurfaceReference, id: string): Promise<Json> {
    const interaction = await this.surfaces.interaction(source, id)
    const outcome = this.#machine.inspect(interaction.executionId!).outcome
    return {interactionId: id, executionId: interaction.executionId!, outcome: outcome ? await this.#machine.outcome(outcome) : null}
  }

  async mount(source: SurfaceReference, mount: string): Promise<string> {
    return (await this.#mount(source, mount)).url
  }

  async #mount(source: SurfaceReference, mount: string): Promise<{url: string; initial?: Json}> {
    source = immutable(readSurface(source))
    const publication = await this.surfaces.resolve(source)
    const head = await this.surfaces.head(source)
    if (!head?.active || head.revision !== source.revision) throw new UIRefusal('Historical UI is inert; open the current revision in Resources')
    if (this.#closed) throw new UIRefusal('UI host is closed')
    const key = address([source, mount])
    let view = this.#mounts.get(key)
    if (!view) {
      // Several retained feed windows can each own dozens of live cards.
      // Keep a host-wide ceiling, independently of per-list row retention.
      if (this.#mounts.size >= 128) throw new UIRefusal('UI mount capacity reached')
      const opening = (async () => {
        const files = await this.#files(publication.document)
        const site = new Site({...files,
          clientScript: uiClient,
          call: (name, input, requestId) => this.#act(source, name, input ?? null, requestId),
          inspect: id => this.#inspect(source, id),
          file: async (path, signal) => {
            const match = /^\/files\/(ui:[a-f0-9]{64})\/(sha256:[a-f0-9]{64})$/.exec(path)
            if (!match) return undefined
            // Only the exact successful action's explicit output operands are
            // delegated. Reading a file never admits/retries an interaction.
            const context = await this.surfaces.context(match[1]!)
            if (!context || address(context.interaction.source) !== address(source)
              || context.publication.actions.find(action => action.name === context.interaction.action)?.access?.files !== 'output')
              throw new UIRefusal('This action has no output file access')
            const head = await this.surfaces.head(source)
            if (!head.active || head.revision !== source.revision) throw new UIRefusal('Historical UI files are unavailable')
            const outcome = context.interaction.executionId ? this.#machine.inspect(context.interaction.executionId).outcome : undefined
            if (outcome?.status !== 'completed' || !references((await this.#machine.outcome(outcome)).content).includes(match[2]!)) throw new UIRefusal('File is outside this action output')
            signal.throwIfAborted()
            return {root: match[2]!, get: root => this.#machine.value(root)}
          },
        })
        try { return {site, url: await site.listen(), ...(files.initial === undefined ? {} : {initial: files.initial})} } catch (error) { await site.close(); throw error }
      })()
      view = {opening, expiresAt: this.#clock.now() + mountLeaseMs, lifetime: new AbortController()}
      this.#mounts.set(key, view)
      const owned = view
      void opening.catch(() => {
        owned.lifetime.abort()
        if (this.#mounts.get(key) === owned) this.#mounts.delete(key)
      })
      void this.#expire(source, mount, owned)
    }
    const {url, initial} = await view.opening
    return {url, ...(initial === undefined ? {} : {initial})}
  }

  renew(source: SurfaceReference, mount: string): void {
    const view = this.#mounts.get(address([source, mount]))
    if (!view || view.lifetime.signal.aborted || view.expiresAt <= this.#clock.now()) throw new UIRefusal('UI mount expired; explicitly reopen the interface')
    view.expiresAt = this.#clock.now() + mountLeaseMs
  }

  async #expire(source: SurfaceReference, mount: string, view: Mount): Promise<void> {
    try {
      while (!view.lifetime.signal.aborted) {
        await this.#clock.wait(Math.max(1, view.expiresAt - this.#clock.now()), view.lifetime.signal)
        if (view.lifetime.signal.aborted || this.#mounts.get(address([source, mount])) !== view) return
        if (view.expiresAt <= this.#clock.now()) { await this.unmount(source, mount); return }
      }
    } catch { /* Unmount/host close cancels this disposable listener's lease. */ }
  }

  async unmount(source: SurfaceReference, mount: string): Promise<void> {
    const key = address([source, mount]), view = this.#mounts.get(key)
    if (!view) return
    // Delete only after closing; a concurrent retry must not overlap listeners.
    view.lifetime.abort()
    const opened = await view.opening.catch(() => undefined)
    await opened?.site.close()
    if (this.#mounts.get(key) === view) this.#mounts.delete(key)
  }

  async close(): Promise<void> {
    this.#closed = true
    await Promise.all([...this.#mounts.values()].map(async view => { view.lifetime.abort(); const opened = await view.opening.catch(() => undefined); await opened?.site.close() }))
    this.#mounts.clear()
    await Promise.all([...this.#previews.values()].map(async pending=>{const opened=await pending.catch(()=>undefined);await opened?.site.close()}))
    this.#previews.clear()
  }
}
