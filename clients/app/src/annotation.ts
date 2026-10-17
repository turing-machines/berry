import type {DataPart} from '../../../machine/ports/content.ts'

// Where a quoted passage, a picture or an area a message comments on came from,
// told to the agent and never shown to the person: a W3C Web Annotation
// (https://www.w3.org/TR/annotation-model/, Recommendation 23 February 2017)
// whose targets link their sources as MCP resource links (MCP 2025-06-18).
// The message carries it as an A2A data part.

export type Selector = (Readonly<{type: 'TextQuoteSelector'; exact: string; prefix: string; suffix: string}>
  | Readonly<{type: 'TextPositionSelector'; start: number; end: number}>
  | Readonly<{type: 'FragmentSelector'; value: string; conformsTo: string}>
  | Readonly<{type: 'CssSelector'; value: string}>) & Readonly<{refinedBy?: Selector}>
export type TextQuoteSelector = Extract<Selector, Readonly<{type: 'TextQuoteSelector'}>>
export type ResourceLink = Readonly<{type: 'resource_link'; uri: string; name: string; mimeType?: string}>
export type SpecificResource = Readonly<{type: 'SpecificResource'; source: ResourceLink; selector?: Selector | readonly Selector[]}>
export type TextualBody = Readonly<{type: 'TextualBody'; value: string; format: 'text/plain'; purpose: 'commenting' | 'describing'}>
/** What a drafted quote or attachment knows of its source: the segments a
 * comment on it targets and what is known about them. */
export type Annotation = Readonly<{target: readonly SpecificResource[]; body?: readonly TextualBody[]}>

export const annotationMediaType = 'application/ld+json;profile="http://www.w3.org/ns/anno.jsonld"'
// RFC 5147 fragments select lines of text; Media Fragments select a rectangle.
const lines = 'http://tools.ietf.org/rfc/rfc5147', mediaFragments = 'http://www.w3.org/TR/media-frags/'
// A quote is told apart from its other occurrences by the text around it.
const context = 32

const base = (address: string) => address.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').at(-1) || address
export const resourceLink = (uri: string, name = base(uri), mimeType?: string): ResourceLink =>
  ({type: 'resource_link', uri, name, ...(mimeType ? {mimeType} : {})})
const describing = (value: string): TextualBody => ({type: 'TextualBody', value, format: 'text/plain', purpose: 'describing'})

// Positions count Unicode code points, as the Web Annotation model requires;
// the offsets given are a JavaScript string's code units.
const points = (text: string) => Array.from(text).length
/** A quote of text[start, end), with the text just before and after it. */
export function textQuote(text: string, start: number, end: number): TextQuoteSelector {
  return {type: 'TextQuoteSelector', exact: text.slice(start, end),
    prefix: Array.from(text.slice(0, start)).slice(-context).join(''), suffix: Array.from(text.slice(end)).slice(0, context).join('')}
}

/** Text quoted from a workspace file, by its quote, its position and its lines. */
export function fileText(path: string, text: string, start: number, end: number): Annotation {
  const line = (offset: number) => text.slice(0, offset).split('\n').length - 1
  return {target: [{type: 'SpecificResource', source: resourceLink(path), selector: [textQuote(text, start, end),
    {type: 'TextPositionSelector', start: points(text.slice(0, start)), end: points(text.slice(0, end))},
    {type: 'FragmentSelector', value: `line=${line(start)},${line(Math.max(start, end - 1)) + 1}`, conformsTo: lines}]}]}
}

export type Page = Readonly<{url: string; title?: string}>
// A served page may be one of the workspace's files: then a comment on it is a
// comment on that file too. When that is unknown, the annotation says so.
export type Served = Readonly<{path: string} | {unknown: string}>

const served = (file: Served | undefined, target: (source: ResourceLink) => SpecificResource): Annotation =>
  !file ? {target: []} : 'path' in file ? {target: [target(resourceLink(file.path))]} : {target: [], body: [describing(file.unknown)]}
const join = (...annotations: readonly Annotation[]): Annotation => ({target: annotations.flatMap(item => item.target),
  ...(annotations.some(item => item.body?.length) ? {body: annotations.flatMap(item => item.body ?? [])} : {})})

/** Text of a page, by the element holding it and the quote within it. */
export function pageText(page: Page, element: string, quote: TextQuoteSelector, file?: Served): Annotation {
  return join({target: [{type: 'SpecificResource', source: resourceLink(page.url, page.title || base(page.url)),
    selector: {type: 'CssSelector', value: element, refinedBy: quote}}]},
  served(file, source => ({type: 'SpecificResource', source, selector: quote})))
}

/** A picture by its address, and by the workspace file serving it. */
export function picture(url: string, name?: string, mimeType?: string, file?: Served): Annotation {
  return join({target: [{type: 'SpecificResource', source: resourceLink(url, name, mimeType)}]},
    served(file, source => ({type: 'SpecificResource', source: {...source, ...(mimeType ? {mimeType} : {})}})))
}

/** An area of a page, in its CSS pixels, and the element shown at its centre. */
export function pageArea(page: Page, area: Readonly<{x: number; y: number; width: number; height: number}>, element?: string): Annotation {
  const source = resourceLink(page.url, page.title || base(page.url))
  return {target: [{type: 'SpecificResource', source, selector: {type: 'FragmentSelector',
    value: `xywh=${Math.round(area.x)},${Math.round(area.y)},${Math.round(area.width)},${Math.round(area.height)}`, conformsTo: mediaFragments}},
  ...(element ? [{type: 'SpecificResource' as const, source, selector: {type: 'CssSelector' as const, value: element}}] : [])]}
}

/** A message of the conversation, by its identity. */
export const quotedMessage = (id: string): Annotation => ({target: [{type: 'SpecificResource', source: resourceLink(id, 'message')}]})

/** A workspace file as a whole. */
export const workspaceFile = (path: string, mimeType?: string): Annotation => ({target: [{type: 'SpecificResource', source: resourceLink(path, base(path), mimeType)}]})

/** The one annotation a message carries: its comment on every source its
 * quote and attachments came from. A message with no known source has none. */
export function messageAnnotation(comment: string, drafted: readonly (Annotation | undefined)[]): DataPart | undefined {
  const known = join(...drafted.filter((item): item is Annotation => !!item))
  if (!known.target.length) return undefined
  const body = [...comment.trim() ? [{type: 'TextualBody', value: comment.trim(), format: 'text/plain', purpose: 'commenting'} as const] : [], ...known.body ?? []]
  return {mediaType: annotationMediaType, data: {'@context': 'http://www.w3.org/ns/anno.jsonld', type: 'Annotation', motivation: 'commenting',
    ...(body.length ? {body} : {}), target: known.target}}
}
