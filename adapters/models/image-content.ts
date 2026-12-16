import {createHash} from 'node:crypto'
import {fitImage, imageDimensions, imageMediaType, type ImageBounds, type ImageRegion} from '../images/image.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {viewContext} from '../content/annotation.ts'
import {readPart} from '../content/parts.ts'
import {modelPart} from './content.ts'

type Fitted = Readonly<{mediaType: string; raw: string; projection: {
  source: {width: number; height: number}; presented: {width: number; height: number}; content: ImageRegion}}>
// One conversation carries the same images in every request; each is fitted once.
const fitted = new Map<string, Promise<Fitted | undefined>>()

async function fit(raw: string, bounds: ImageBounds): Promise<Fitted | undefined> {
  const bytes = Buffer.from(raw, 'base64')
  try {
    const {width, height} = await imageDimensions(bytes)
    if (bytes.length <= bounds.bytes && Math.max(width, height) <= (bounds.edge ?? 2048)
      && Math.min(width, height) >= (bounds.minimumEdge ?? 1)) return undefined
    const image = await fitImage(bytes, bounds)
    return {mediaType: image.mediaType, raw: image.bytes.toString('base64'), projection: {
      source: {width, height}, presented: {width: image.width, height: image.height}, content: image.content}}
  } catch {return undefined} // The provider judges bytes this owner cannot decode.
}

function fittedImage(raw: string, bounds: ImageBounds): Promise<Fitted | undefined> {
  const key = createHash('sha256').update(JSON.stringify(bounds)).update(raw).digest('hex')
  let pending = fitted.get(key)
  if (!pending) {
    pending = fit(raw, bounds)
    fitted.set(key, pending)
    if (fitted.size > 32) fitted.delete(fitted.keys().next().value!)
  }
  return pending
}

// Project only media. Metadata and literal data inside a part do not acquire
// image semantics even when they happen to contain a field named "raw".
export async function fitObservation(value: Value, bounds: ImageBounds): Promise<Value> {
  const fitPart = async (part: Value): Promise<Value> => {
    if (!isObject(part) || typeof part.raw !== 'string' || typeof part.mediaType !== 'string') return part
    let source: ReturnType<typeof modelPart>
    try {source = modelPart(readPart(part))} catch {return part}
    if ('text' in source || !imageMediaType(part.mediaType) || Object.keys(source.mime.parameters).length) return part
    const image = await fittedImage(part.raw, bounds)
    if (!image) return part
    const {projection, ...media} = image, metadata = isObject(part.metadata) ? part.metadata : {}
    const view = metadata[viewContext]
    return {...part, ...media, metadata: {...metadata, [viewContext]: {...isObject(view) ? view : {}, imageProjection: projection}}}
  }
  const visit = async (item: Value): Promise<Value> => {
    if (Array.isArray(item)) {
      const items = await Promise.all(item.map(visit))
      return items.every((v, i) => v === item[i]) ? item : items
    }
    if (!isObject(item)) return item
    if (hasKeys(item, ['parts']) && Array.isArray(item.parts)) {
      const source = item.parts, parts = await Promise.all(source.map(fitPart))
      return parts.every((v, i) => v === source[i]) ? item : {parts}
    }
    if (typeof item.raw === 'string' && typeof item.mediaType === 'string') return fitPart(item)
    const entries = await Promise.all(Object.entries(item).map(async ([key, child]) => [key, await visit(child)] as const))
    return entries.every(([key, child]) => child === item[key]) ? item : Object.fromEntries(entries)
  }
  return visit(value)
}
