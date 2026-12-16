import {catalogId, validateForms, type A2UISnapshot} from '../../adapters/a2ui/forms.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {FilePart} from '../../runtime/memory/file.ts'
import {digestSchema, isDigest, isReference, referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import type {Schema} from '../../runtime/linking/contract.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {MediaType} from '../../utils/media-type.ts'
import {isSurface, surfaceSchema, type Surface} from './surface.ts'

export type DocumentResource = Readonly<{installation: string; export: string; index?: string}>
export type Action = Readonly<{name: string; entry: string; uses: number}>
export type Draft = Readonly<{name: string; version: number; value: Value}>
export type PublishedDocument = Readonly<{format: 'html'; document: string} | {format: 'a2ui'; document: A2UISnapshot} | {format: 'application'; process: string; instance: string}>
export type Publication = PublishedDocument & Readonly<{type: 'ui.publication'; source: Surface; title: string; fallback: string;
  resource?: DocumentResource & Readonly<{root: string}>; media?: FilePart; actions: readonly Action[]; draft?: Draft; cancelled?: true}>
export type Publish = Readonly<{ title: string; fallback: string; previous?: Surface; actions?: readonly Action[];
  draft?: Draft; media?: Reference} & ({format: 'application'; process: string} | {format: 'html'; document: string} | {format: 'a2ui'; document: readonly Value[]} | {format: 'a2ui' | 'html'; resource: DocumentResource})>

const text = {type: 'string', minLength: 1, maxLength: 512} as const
const version = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER} as const
const named = {type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.-]+$'} as const
const resource = {type: 'object', properties: {installation: text, export: text, index: text},
  required: ['installation', 'export'], additionalProperties: false} as const
// An action name is a UI identifier. Its handler is an existing binding in
// the caller's scope and can be a package specifier or a file#function.
const action = {type: 'object', properties: {name: named, entry: {...text, pattern: '\\S'}, uses: {type: 'integer', minimum: 1, maximum: 32}},
  required: ['name', 'entry', 'uses'], additionalProperties: false} as const
const draft = {type: 'object', properties: {name: named, version, value: {}}, required: ['name', 'version', 'value'], additionalProperties: false} as const

const publication = {title: text, fallback: {type: 'string'}, previous: surfaceSchema} as const
const interactive = {media: referenceSchema, draft, actions: {type: 'array', maxItems: 32, items: action}} as const
const document = {html: {type: 'string'}, a2ui: {type: 'array', minItems: 1, maxItems: 256}} as const

// Actions carry an input for a previously declared handler. Neither the browser
// nor a generated document chooses a binding, grant or session on submission.
export const publicationInputs = {
  publish: {type: 'object', oneOf: [
    ...Object.entries(document).map(([format, schema]) => ({type: 'object', additionalProperties: false,
      properties: {...publication, ...interactive, format: {const: format}, document: schema}, required: ['format', 'title', 'fallback', 'document']})),
    {type: 'object', additionalProperties: false, properties: {...publication, ...interactive, format: {enum: Object.keys(document)}, resource},
      required: ['format', 'title', 'fallback', 'resource']},
    {type: 'object', additionalProperties: false, properties: {...publication, format: {const: 'application'}, process: digestSchema},
      required: ['format', 'title', 'fallback', 'process']},
  ]},
  inspect: {type: 'object', properties: {source: {...surfaceSchema, required: ['surface']}, draft: named}, required: ['source'], additionalProperties: false},
  action: {type: 'object', oneOf: [
    {type: 'object', properties: {source: surfaceSchema, action: named, input: {}, draftVersion: {...version, minimum: 1}},
      required: ['source', 'action', 'input'], additionalProperties: false},
    {type: 'object', properties: {source: surfaceSchema, draft, cancel: {const: true}}, required: ['source', 'draft'], additionalProperties: false},
  ]},
} as const satisfies Readonly<Record<string, Schema>>

export type ActionInput = Readonly<{source: Surface} & ({action: string; input: Value; draftVersion?: number} | {draft: Draft; cancel?: true})>

const actionName = new RegExp(named.pattern)
export const isPublicationName = (value: unknown): value is string => typeof value === 'string' && value.length <= named.maxLength && actionName.test(value)

// The client treats only a complete publication envelope as an interactive
// document. Sending input still uses the SDK's selected session authority.
export function readPublication(value: unknown): Publication | undefined {
  if (!isObject(value) || value.type !== 'ui.publication' || !(value.format === 'html' && typeof value.document === 'string' || value.format === 'a2ui'
    || value.format === 'application' && isDigest(value.process) && typeof value.instance === 'string' && /^[a-f0-9]{32}$/.test(value.instance)
      && value.document === undefined && value.resource === undefined && value.media === undefined && value.draft === undefined && Array.isArray(value.actions) && !value.actions.length)
    || typeof value.title !== 'string' || typeof value.fallback !== 'string' || !isSurface(value.source)
    || !Array.isArray(value.actions) || value.actions.length > 32 || value.actions.some(item => !isObject(item)
      || !hasKeys(item, ['name', 'entry', 'uses']) || !isPublicationName(item.name) || typeof item.entry !== 'string' || !item.entry.trim() || item.entry.length > text.maxLength
      || !Number.isSafeInteger(item.uses) || Number(item.uses) < 1 || Number(item.uses) > action.properties.uses.maximum)
    || value.draft !== undefined && (!isObject(value.draft) || !hasKeys(value.draft, ['name', 'version', 'value']) || !isPublicationName(value.draft.name)
      || !Number.isSafeInteger(value.draft.version) || Number(value.draft.version) < 1)
    || value.media !== undefined && (!isObject(value.media) || !hasKeys(value.media, ['file', 'filename', 'mediaType', 'bytes'])
      || !isReference(value.media.file) || typeof value.media.filename !== 'string' || !value.media.filename
      || !Number.isSafeInteger(value.media.bytes) || Number(value.media.bytes) < 0)
    || value.cancelled !== undefined && (value.cancelled !== true || !value.draft || value.actions.length !== 0)
    || value.resource !== undefined && (!isObject(value.resource) || !hasKeys(value.resource, ['installation', 'export', 'root'], ['index'])
      || typeof value.resource.installation !== 'string' || typeof value.resource.export !== 'string' || typeof value.resource.root !== 'string'
      || value.resource.index !== undefined && typeof value.resource.index !== 'string')) return undefined
  if (value.format === 'a2ui') {
    if (!isObject(value.document) || value.document.catalogId !== catalogId) return undefined
    try {validateForms(value.document as A2UISnapshot)} catch {return undefined}
  }
  if (value.media !== undefined) {
    try {new MediaType(value.media.mediaType)} catch {return undefined}
  }
  return value as unknown as Publication
}
