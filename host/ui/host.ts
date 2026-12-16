import {resultObject} from '../../runtime/linking/contract.ts'
import type {OpenApplication} from './application.ts'
import {A2UI, parseA2UI, validateAction} from '../../adapters/a2ui/protocol.ts'
import type {PackageDirectory} from '../../adapters/files/archive.ts'
import {failure} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {decodeUtf8} from '../../utils/utf8.ts'
import {publicationInputs, type PublishedDocument, type ActionInput, type DocumentResource, type Publication, type Publish} from './publication.ts'
import {surfacePrefix, surfaceSchema} from './surface.ts'

type Saved = Readonly<{publication: Publication; authority: string; targets: Readonly<Record<string, string>>;
  interactions: readonly Readonly<{action: string; entry: string; input: Value; request: string}>[]}>
type SurfaceQuery = Readonly<{surface: string; revision?: number}>
type SelectedDirectory = Readonly<{root: string; directory: PackageDirectory}>
const descriptions = {
  publish: 'Publish an HTML document, A2UI form, selected package export or owned application process to the original session. Replace only the exact previous revision.',
  inspect: 'Read the current publication, editable draft and accepted interactions from this session.',
  action: 'Save the versioned draft or consume a declared action for its original session and current publication revision.',
} as const

// One domain owner serves generated documents and captured package content.
// The transport, browser and publisher borrow the original Session; the
// Journal fences mutation, including once-only actions, on that activation.
export class UIHost {
  static readonly scope = 'ui.publications'
  readonly facilities = new Map<string, BindingDefinition>()

  constructor(readDirectory: (session: string, resource: DocumentResource, signal: AbortSignal) => Promise<SelectedDirectory>,
    replaced: (session: string, previous: Publication['source']) => Promise<void> | undefined, application?: OpenApplication) {
    for (const key of Object.keys(descriptions) as (keyof typeof descriptions)[]) {
      const id = 'ui.' + key, body = new Content({kind: id}, 4096)
      this.facilities.set(body.ref, {id, body: body.value, description: descriptions[key], input: publicationInputs[key],
        output: key === 'publish' ? surfaceSchema : key === 'inspect'
          ? resultObject({publication: {type: 'object'}, draft: {type: ['object', 'null']}, interactions: resultObject({items: {type: 'array'}, more: {type: 'boolean'}})})
          : {oneOf: [resultObject({publication: {type: 'object'}}), resultObject({source: surfaceSchema, draft: {type: 'object'}}), resultObject({source: surfaceSchema, action: {type: 'string'}, entry: {type: 'string'}, request: {type: 'string'}, input: {}})]},
        executor: {stateScope: UIHost.scope, async execute(ctx) {
          try {
            const authority = ctx.callerGrant!
            if (key === 'publish') {
              const input = ctx.input as Publish
              const document = input.format === 'application'
                ? await applicationDocument(input, ctx.sessionId, application)
                : await publishedDocument(input, resource => readDirectory(ctx.sessionId, resource, ctx.signal))
              let media: Publication['media']
              if (input.media) {
                const file = await ctx.content.open(input.media.$ref, ctx.signal)
                media = {file: input.media, filename: file.filename, mediaType: file.mediaType, bytes: file.bytes}
              }
              const actions = input.actions ?? []
              if (new Set(actions.map(action => action.name)).size !== actions.length) throw new Error('Duplicate publication action')
              if (document.format === 'a2ui') for (const component of document.document.components) {
                if (component.component !== 'Button') continue
                const {event} = component.action as {event: {name: string}}
                if (!actions.some(action => action.name === event.name)) throw new Error('A2UI button requires a published action')
              }
              const targets = Object.fromEntries(actions.map(action => [action.name, authority.resolve(action.entry).id]))
              const surface = input.previous?.surface ?? new Content([ctx.sessionId, ctx.id], 8192).ref.replace('sha256:', surfacePrefix)
              const value = await ctx.ownedState!(surface, entry => {
                const saved = input.previous ? current(entry.value, input.previous, authority.identity) : undefined
                if (!saved && entry.version) throw new Error('Publication already exists')
                if (saved?.publication.cancelled) throw new Error('This draft was cancelled')
                const original = saved?.publication.draft
                if (saved?.interactions.length && (input.draft || actions.some(action => !saved.publication.actions.some(previous =>
                  previous.name === action.name && previous.entry === action.entry && previous.uses >= action.uses))))
                  throw new Error('An accepted action cannot be rearmed or edited')
                if (saved && actions.some(action => Object.hasOwn(saved.targets, action.name) && targets[action.name] !== saved.targets[action.name]))
                  throw new Error('Publication action belongs to its original grant')
                if (input.draft && (input.draft.version !== (original?.version ?? 0) || original && original.name !== input.draft.name))
                  throw new Error('Publication draft version differs')
                const interactions = saved?.interactions ?? []
                // The acceptance record retains the submitted input. A receipt
                // that closes the last action must not offer another editable draft.
                const draft = input.draft ? {...input.draft, version: input.draft.version + 1}
                  : interactions.length && !actions.length ? undefined : original
                const publication: Publication = {type: 'ui.publication', source: {surface, revision: (saved?.publication.source.revision ?? 0) + 1},
                  title: input.title, fallback: input.fallback, ...document, ...(media && {media}), ...(draft && {draft}), actions}
                return {result: publication, replacement: {publication, authority: authority.identity, targets, interactions}}
              })
              // The document was accepted before delivery. Loss of an output
              // attachment cannot turn that durable decision into a refusal.
              if (input.previous) await replaced(ctx.sessionId, input.previous)
              try {await ctx.io.write(value)} catch (error) {return {status: 'unknown', value: failure(error)}}
              return {status: 'completed', value: (value as Publication).source}
            }
            if (key === 'inspect') {
              const {source, draft} = ctx.input as {source: SurfaceQuery; draft?: string}
              const value = await ctx.ownedState!(source.surface, entry => {
                const saved = current(entry.value, source, authority.identity)
                if (draft && draft !== saved.publication.draft?.name) throw new Error('Publication draft differs')
                return {result: {owned: true, current: true, publication: saved.publication, draft: saved.publication.draft ?? null,
                  interactions: {items: saved.interactions, more: false}}}
              })
              return {status: 'completed', value}
            }
            const input = ctx.input as ActionInput
            const value = await ctx.ownedState!(input.source.surface, entry => {
              const saved = current(entry.value, input.source, authority.identity)
              if (saved.publication.cancelled) throw new Error('This draft was cancelled')
              if ('draft' in input) {
                const draft = saved.publication.draft
                if (!draft || draft.name !== input.draft.name || draft.version !== input.draft.version)
                  throw new Error('Publication draft version differs')
                if (saved.interactions.length) throw new Error('The publication already has an accepted action')
                const updated = {...input.draft, version: draft.version + 1}
                if (input.cancel) {
                  // Save the last edits and close the original offer in the same
                  // transaction. Concurrent sends either won already or see a closed draft.
                  const publication: Publication = {...saved.publication, draft: updated, actions: [], cancelled: true,
                    source: {...input.source, revision: input.source.revision + 1}}
                  return {result: {publication}, replacement: {...saved, publication}}
                }
                return {result: {source: input.source, draft: updated}, replacement: {...saved, publication: {...saved.publication, draft: updated}}}
              }
              const action = saved.publication.actions.find(action => action.name === input.action)
              if (!action) throw new Error('Action is outside the published selection')
              if (saved.publication.draft?.version !== input.draftVersion) throw new Error('Publication draft version differs')
              const selected = authority.resolve(action.entry)
              if (selected.id !== saved.targets[action.name]) throw new Error('Publication action belongs to its original grant')
              if (saved.publication.format === 'a2ui') validateAction(saved.publication.document, action.name, input.input)
              selected.validate(input.input)
              const uses = saved.interactions.filter(accepted => accepted.action === action.name)
              if (uses.length >= action.uses)
                throw new Error(`The published action has exhausted its allowance of ${action.uses} uses. Check the accepted actions and request a new publication for additional work.`)
              if (uses.some(accepted => accepted.entry !== action.entry))
                throw new Error('The action binding changed after an earlier use. Reopen the current publication and check its binding before submitting.')
              const accepted = {action: action.name, entry: action.entry, request: ctx.id, input: input.input}
              return {result: {...accepted, source: input.source}, replacement: {...saved, interactions: [...saved.interactions, accepted]}}
            })
            return {status: 'completed', value}
          } catch (error) {return {status: 'failed', value: failure(error)}}
        }}})
    }
  }
}

function current(value: Value, source: SurfaceQuery, authority: string): Saved {
  const saved = value as Saved | null
  if (!saved || saved.publication.source.surface !== source.surface) throw new Error('Publication is unavailable in this session')
  if (saved.authority !== authority) throw new Error('Publication belongs to its original grant')
  // Observation can follow a surface. Mutations always supply the revision
  // they observed, so a human edit cannot be overwritten by a stale action.
  if (source.revision !== undefined && saved.publication.source.revision !== source.revision) throw new Error('Publication revision differs')
  return saved
}

// State records the original admission. Reusing a caller's process ID must
// never repoint an existing browser publication at another incarnation.
async function applicationDocument(input: Extract<Publish, {format: 'application'}>, session: string, open?: OpenApplication) {
  if (!open || input.actions?.length || input.media || input.draft || 'document' in input || 'resource' in input)
    throw new Error('Application publication requires a process provided by this session')
  const lease = await open(input.process, session)
  try {return {format: 'application' as const, process: input.process, instance: lease.instance}}
  finally {await lease.release()}
}

// Package selection supplies immutable bytes. Both forms of authoring end at
// the same validated document before the session can accept its publication.
async function publishedDocument(input: Exclude<Publish, {format: 'application'}>, readDirectory: (resource: DocumentResource) => Promise<SelectedDirectory>):
  Promise<PublishedDocument & Pick<Publication, 'resource'>> {
  if ('resource' in input) {
    const {directory, root} = await readDirectory(input.resource)
    const resource = {...input.resource, root}
    const path = input.resource.index ?? (input.format === 'html' ? 'index.html' : 'index.jsonl')
    if (input.format === 'a2ui') return {format: 'a2ui', document: parseA2UI(directory.read(path)), resource}
    if (!/\.html?$/i.test(path)) throw new Error('Publication requires a selected HTML file')
    return {format: 'html', document: decodeUtf8(directory.read(path)), resource}
  }
  if (input.format === 'html') {
    if (typeof input.document !== 'string') throw new Error('HTML document must be text')
    return {format: 'html', document: input.document}
  }
  if (!Array.isArray(input.document)) throw new Error('A2UI requires an array of complete protocol messages')
  const protocol = new A2UI()
  for (const message of input.document) protocol.apply(message)
  return {format: 'a2ui', document: protocol.snapshot()}
}
