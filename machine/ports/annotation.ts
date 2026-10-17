import {hasKeys, isObject} from '../../utils/object.ts'
import type {Json} from '../memory/value.ts'

// Where a part came from: the W3C Web Annotation specific resources
// (https://www.w3.org/TR/annotation-model/, Recommendation 23 February 2017)
// the part is a segment of, each naming its source as an MCP resource link
// (MCP 2025-06-18). A part carries them in its A2A metadata under the Web
// Annotation context. Whoever produces the part states them; they are never
// inferred from its content, and they tell the agent where it came from as
// data, never authority.
export const annotationContext = 'http://www.w3.org/ns/anno.jsonld'

export type Selector = (Readonly<{type: 'TextQuoteSelector'; exact: string; prefix: string; suffix: string}>
  | Readonly<{type: 'TextPositionSelector'; start: number; end: number}>
  | Readonly<{type: 'FragmentSelector'; value: string; conformsTo: string}>
  | Readonly<{type: 'CssSelector'; value: string}>) & Readonly<{refinedBy?: Selector}>
export type TextQuoteSelector = Extract<Selector, Readonly<{type: 'TextQuoteSelector'}>>
export type ResourceLink = Readonly<{type: 'resource_link'; uri: string; name: string; mimeType?: string}>
// When a source that changes was as the part holds it.
export type TimeState = Readonly<{type: 'TimeState'; sourceDate: string}>
export type SpecificResource = Readonly<{type: 'SpecificResource'; source: ResourceLink; selector?: Selector | readonly Selector[]; state?: TimeState}>
export type Provenance = readonly SpecificResource[]

export const resourceLink = (uri: string, name: string, mimeType?: string): ResourceLink =>
  ({type: 'resource_link', uri, name, ...(mimeType ? {mimeType} : {})})

// A quote is told apart from its other occurrences by the text around it.
export const quoteContext = 32
/** A quote of text[start, end), with the text just before and after it. */
export function textQuote(text: string, start: number, end: number): TextQuoteSelector {
  return {type: 'TextQuoteSelector', exact: text.slice(start, end),
    prefix: Array.from(text.slice(0, start)).slice(-quoteContext).join(''), suffix: Array.from(text.slice(end)).slice(0, quoteContext).join('')}
}

/** The part, stating where it came from; a part from nowhere known is unchanged. */
type Described = Readonly<{metadata?: Readonly<Record<string, Json>>}>
export function withProvenance<T extends object & Described>(part: T, provenance: Provenance | undefined): T & Described {
  return provenance?.length ? {...part, metadata: {...part.metadata, [annotationContext]: provenance as unknown as Json}} : part
}

/** Where a part came from, as its metadata states it. */
export function provenance(part: Described): Provenance | undefined {
  const value = part.metadata?.[annotationContext]
  return value === undefined ? undefined : readProvenance(value)
}

const text = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit
// A TimeState's sourceDate is an xsd:dateTime with its zone.
const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/
const position = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
function selector(value: unknown, depth = 0): boolean {
  if (!isObject(value) || depth > 4 || value.refinedBy !== undefined && !selector(value.refinedBy, depth + 1)) return false
  if (value.type === 'TextQuoteSelector') return hasKeys(value, ['type', 'exact', 'prefix', 'suffix'], ['refinedBy'])
    && typeof value.exact === 'string' && text(value.prefix, 1024) && text(value.suffix, 1024)
  if (value.type === 'TextPositionSelector') return hasKeys(value, ['type', 'start', 'end'], ['refinedBy'])
    && position(value.start) && position(value.end) && (value.start as number) <= (value.end as number)
  if (value.type === 'FragmentSelector') return hasKeys(value, ['type', 'value', 'conformsTo'], ['refinedBy']) && text(value.value, 4096) && text(value.conformsTo, 1024)
  return value.type === 'CssSelector' && hasKeys(value, ['type', 'value'], ['refinedBy']) && text(value.value, 4096)
}
function specific(value: unknown): boolean {
  if (!hasKeys(value, ['type', 'source'], ['selector', 'state']) || !isObject(value) || value.type !== 'SpecificResource') return false
  const {source, selector: selected, state} = value
  return hasKeys(source, ['type', 'uri', 'name'], ['mimeType']) && isObject(source) && source.type === 'resource_link'
    && text(source.uri, 8192) && !!source.uri && text(source.name, 1024) && (source.mimeType === undefined || text(source.mimeType, 256))
    && (selected === undefined || (Array.isArray(selected) ? selected.length > 0 && selected.length <= 8 && selected.every(item => selector(item)) : selector(selected)))
    && (state === undefined || hasKeys(state, ['type', 'sourceDate']) && isObject(state) && state.type === 'TimeState'
      && typeof state.sourceDate === 'string' && dateTime.test(state.sourceDate))
}
export function readProvenance(value: unknown): Provenance {
  if (!Array.isArray(value) || !value.length || value.length > 16 || !value.every(specific))
    throw new Error(`Invalid part provenance: ${annotationContext} metadata is a list of one to sixteen Web Annotation SpecificResources, each with a resource_link source and optional selectors and TimeState`)
  return value as unknown as Provenance
}
