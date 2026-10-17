import {resourceLink, textQuote, type Provenance, type ResourceLink, type SpecificResource, type TextQuoteSelector} from '../../../machine/ports/annotation.ts'
import {destinationURL} from '../../../machine/ports/destination.ts'

// Where something a person marks, drags or captures in this client came from:
// the Web Annotation specific resources a part carries in its metadata
// (machine/ports/annotation.ts). Berry's own messages and workspace files are
// named by their Berry addresses on the machine they belong to.

export type Machine = Readonly<{machineId: string; generation: number}>
// RFC 5147 fragments select lines of text; Media Fragments select a rectangle.
const lines = 'http://tools.ietf.org/rfc/rfc5147', mediaFragments = 'http://www.w3.org/TR/media-frags/'

const base = (address: string) => address.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').at(-1) || address
// Positions count Unicode code points, as the Web Annotation model requires;
// the offsets given are a JavaScript string's code units.
const points = (text: string) => Array.from(text).length

/** A file of a workspace, by its Berry address, as it is now. */
export const workspaceFile = (machine: Machine, resource: string, path: string, mimeType?: string): SpecificResource =>
  ({type: 'SpecificResource', source: resourceLink(destinationURL({kind: 'file', resource, id: path, ...machine}), base(path), mimeType),
    state: {type: 'TimeState', sourceDate: new Date().toISOString()}})

/** Text of a workspace file, by its quote, its position and its lines. */
export function fileQuote(file: SpecificResource, text: string, start: number, end: number): SpecificResource {
  const line = (offset: number) => text.slice(0, offset).split('\n').length - 1
  return {...file, selector: [textQuote(text, start, end),
    {type: 'TextPositionSelector', start: points(text.slice(0, start)), end: points(text.slice(0, end))},
    {type: 'FragmentSelector', value: `line=${line(start)},${line(Math.max(start, end - 1)) + 1}`, conformsTo: lines}]}
}

/** Text of a message of a thread, by its quote. */
export const messageQuote = (machine: Machine, thread: string, id: string, text: string, start: number, end: number): SpecificResource =>
  ({type: 'SpecificResource', source: resourceLink(destinationURL({kind: 'message', thread, id, ...machine}), 'message'), selector: textQuote(text, start, end)})

export type Page = Readonly<{url: string; title?: string}>
// A served page may be one of the workspace's files: then what comes from the
// page comes from that file too. The host that knows the workspace names it.
export type Served = (url: string) => SpecificResource | undefined
const page = (value: Page): ResourceLink => resourceLink(value.url, value.title || base(value.url))

/** Text of a page, by the element holding it and the quote within it, and by
 * the workspace file serving the page. */
export const pageText = (value: Page, element: string, quote: TextQuoteSelector, served?: SpecificResource): Provenance =>
  [{type: 'SpecificResource', source: page(value), selector: {type: 'CssSelector', value: element, refinedBy: quote}}, ...served ? [{...served, selector: quote}] : []]

/** A picture by its address, and by the workspace file serving it. */
export const picture = (url: string, name?: string, mimeType?: string, served?: SpecificResource): Provenance =>
  [{type: 'SpecificResource', source: resourceLink(url, name ?? base(url), mimeType)}, ...served ? [served] : []]

/** An area of a page, in its CSS pixels, the element shown at its centre, and
 * the workspace file serving the page. */
export function pageArea(value: Page, area: Readonly<{x: number; y: number; width: number; height: number}>, element?: string, served?: SpecificResource): Provenance {
  const source = page(value)
  return [{type: 'SpecificResource', source, selector: {type: 'FragmentSelector',
    value: `xywh=${Math.round(area.x)},${Math.round(area.y)},${Math.round(area.width)},${Math.round(area.height)}`, conformsTo: mediaFragments}},
  ...element ? [{type: 'SpecificResource' as const, source, selector: {type: 'CssSelector' as const, value: element}}] : [], ...served ? [served] : []]
}
