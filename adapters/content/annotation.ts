import {hasKeys, isObject, sameValue} from '../../utils/object.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {dateTime} from '../../utils/date.ts'

// Where a part came from: the W3C Web Annotation specific resources
// (https://www.w3.org/TR/annotation-model/, Recommendation 23 February 2017)
// the part is a segment of, each naming its source by IRI. A part
// carries these targets in its A2A metadata under the Web
// Annotation context. Whoever produces the part states them; they are never
// inferred from its content, and they tell the agent where it came from as
// data, never authority.
export const annotationContext = 'http://www.w3.org/ns/anno.jsonld'
// The observed representation belongs to the selected part, just as its
// source does. Removing that part removes all of its context.
export const viewContext = 'berry.view'
// Sampling times describe evidence, never an action lease or a resource
// revision. Pixels and their context may come from different reads (notably a
// frozen screen selection followed by live accessibility inspection).
export const observationContext = 'berry.observation'

export type ObservationPeriod = Readonly<{startedAt: string; completedAt: string}>
export type Observation = Readonly<{content?: ObservationPeriod; context?: ObservationPeriod}>
export function readObservationPeriod(value: unknown): ObservationPeriod {
  if (!isObject(value) || !hasKeys(value, ['startedAt', 'completedAt'])
    || typeof value.startedAt !== 'string' || !dateTime(value.startedAt)
    || typeof value.completedAt !== 'string' || !dateTime(value.completedAt))
    throw new Error('Invalid observation period')
  // Wall clocks may adjust during a read. Preserve both measurements rather
  // than inventing monotonicity; durations belong to the existing logger clock.
  return value as ObservationPeriod
}
export function readObservation(value: unknown): Observation {
  if (!isObject(value) || !hasKeys(value, [], ['content', 'context']) || !Object.keys(value).length) throw new Error('Invalid observation periods')
  Object.values(value).forEach(readObservationPeriod)
  return value as Observation
}
export function readView(value: unknown): Value {
  if (!isObject(value)) throw new Error('Invalid selected view')
  try {return capture(value, 16384)}
  catch (cause) {throw new Error('Invalid selected view', {cause})}
}

export type Selector = (Readonly<{type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string}>
  | Readonly<{type: 'TextPositionSelector'; start: number; end: number}>
  | Readonly<{type: 'FragmentSelector'; value: string; conformsTo: string}>
  | Readonly<{type: 'CssSelector'; value: string}>) & Readonly<{refinedBy?: Selector}>
export type TextQuoteSelector = Extract<Selector, Readonly<{type: 'TextQuoteSelector'}>>
export type WebResource = Readonly<{id: string; label?: string; format?: string}>
// When a source that changes was as the part holds it.
export type TimeState = Readonly<{type: 'TimeState'; sourceDate: string}>
export type SpecificResource = Readonly<{type: 'SpecificResource'; source: WebResource; selector?: Selector | readonly Selector[]; state?: TimeState}>
export type Provenance = readonly SpecificResource[]
export type Annotation = Readonly<{'@context': typeof annotationContext; type: 'Annotation'; id: string; target: Provenance}>

// A quote is told apart from its other occurrences by the text around it.
export const quoteContext = 32
/** A quote of text[start, end), with the text just before and after it. */
export function textQuote(text: string, start: number, end: number): TextQuoteSelector {
  return {type: 'TextQuoteSelector', exact: text.slice(start, end),
    prefix: Array.from(text.slice(0, start).slice(-quoteContext * 2)).slice(-quoteContext).join(''),
    suffix: Array.from(text.slice(end).slice(0, quoteContext * 2)).slice(0, quoteContext).join('')}
}

/** The part, stating where it came from; a part from nowhere known is unchanged. */
type Described = Readonly<{metadata?: Readonly<Record<string, Value>>}>
export function withProvenance<T extends object & Described>(part: T, provenance: Provenance | undefined): T & Described {
  if (!provenance?.length) return part
  const target = readProvenance(provenance), previous = part.metadata?.[annotationContext]
  if (previous !== undefined && sameValue(readAnnotation(previous).target, target)) return part
  // Mint an identity when the selection is authored. All readers receive the
  // recorded document, including when a captured part crosses another adapter.
  const annotation: Annotation = {'@context': annotationContext, id: 'urn:uuid:' + crypto.randomUUID(), type: 'Annotation', target}
  return {...part, metadata: {...part.metadata, [annotationContext]: annotation}}
}

const text = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit
const iri = (value: unknown) => typeof value === 'string' && value.length <= 8192 && URL.canParse(value)
const position = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
function selector(value: unknown, depth = 0): boolean {
  if (!isObject(value) || depth > 4 || value.refinedBy !== undefined && !selector(value.refinedBy, depth + 1)) return false
  if (value.type === 'TextQuoteSelector') return hasKeys(value, ['type', 'exact'], ['prefix', 'suffix', 'refinedBy'])
    && typeof value.exact === 'string' && (value.prefix === undefined || text(value.prefix, 1024))
    && (value.suffix === undefined || text(value.suffix, 1024))
  if (value.type === 'TextPositionSelector') return hasKeys(value, ['type', 'start', 'end'], ['refinedBy'])
    && position(value.start) && position(value.end) && (value.start as number) <= (value.end as number)
  if (value.type === 'FragmentSelector') return hasKeys(value, ['type', 'value', 'conformsTo'], ['refinedBy']) && text(value.value, 4096) && text(value.conformsTo, 1024)
  return value.type === 'CssSelector' && hasKeys(value, ['type', 'value'], ['refinedBy']) && text(value.value, 4096)
}
export function readSelectors(value: unknown): readonly Selector[] {
  if (!Array.isArray(value) || value.length > 8 || !value.every(item => selector(item))) throw new Error('Invalid selection selectors')
  return value as readonly Selector[]
}
function specific(value: unknown): boolean {
  if (!hasKeys(value, ['type', 'source'], ['selector', 'state']) || !isObject(value) || value.type !== 'SpecificResource') return false
  const {source, selector: selected, state} = value
  return hasKeys(source, ['id'], ['label', 'format']) && isObject(source)
    && iri(source.id)
    && (source.label === undefined || text(source.label, 1024)) && (source.format === undefined || text(source.format, 256))
    && (selected === undefined || (Array.isArray(selected) ? selected.length > 0 && selected.length <= 8 && selected.every(item => selector(item)) : selector(selected)))
    && (state === undefined || hasKeys(state, ['type', 'sourceDate']) && isObject(state) && state.type === 'TimeState'
      && typeof state.sourceDate === 'string' && dateTime(state.sourceDate))
}
export function readProvenance(value: unknown): Provenance {
  if (!Array.isArray(value) || !value.length || value.length > 16 || !value.every(specific))
    throw new Error('Invalid part provenance: expected Web Annotation targets with source IRIs and optional selectors and TimeState')
  return value as unknown as Provenance
}

export function readAnnotation(value: unknown): Annotation {
  if (!isObject(value) || !hasKeys(value, ['@context', 'id', 'type', 'target']) || value['@context'] !== annotationContext
    || value.type !== 'Annotation' || !iri(value.id))
    throw new Error('Invalid Web Annotation identity or context')
  readProvenance(value.target)
  return value as Annotation
}
