import {createHash} from 'node:crypto'
import type {Json} from '../../machine/memory/value.ts'
import {fitImage, imageDimensions, imageMediaType} from '../images/image.ts'

// Every request resends every image it carries, and a model sees no more than
// about two thousand pixels on a side. An image beyond either bound is given
// to the model as a JPEG within both; one within them is given exactly. The
// originals stay in History, and the same image always yields the same bytes.
export type ImageBound = Readonly<{bytes: number; edge: number}>
export const modelImage: ImageBound = Object.freeze({bytes: 1_048_576, edge: 2048})

type Fitted = Readonly<{mediaType: string; raw: string}>
// One conversation carries the same images in every request; each is fitted once.
const fitted = new Map<string, Promise<Fitted | undefined>>()

async function fit(raw: string, bound: ImageBound): Promise<Fitted | undefined> {
  const bytes = Buffer.from(raw, 'base64')
  try {
    const {width, height} = await imageDimensions(bytes)
    if (bytes.length <= bound.bytes && Math.max(width, height) <= bound.edge) return undefined
    const image = await fitImage(bytes, bound.bytes, bound.edge)
    return {mediaType: image.mediaType, raw: image.bytes.toString('base64')}
  } catch {return undefined} // The provider judges bytes this owner cannot decode.
}

function fittedImage(raw: string, bound: ImageBound): Promise<Fitted | undefined> {
  const key = `${createHash('sha256').update(raw).digest('hex')} ${bound.bytes} ${bound.edge}`
  let pending = fitted.get(key)
  if (!pending) {
    pending = fit(raw, bound)
    fitted.set(key, pending)
    if (fitted.size > 32) fitted.delete(fitted.keys().next().value!)
  }
  return pending
}

// Every native image part in a model input, wherever it is nested, fitted in
// parallel; an input with nothing to fit is returned as the same value. A
// connection with a smaller request bound gives its own image bound.
export async function fitImages<T>(input: T, bound: ImageBound = modelImage): Promise<T> {
  const visit = async (value: Json): Promise<Json> => {
    if (Array.isArray(value)) {
      const items = await Promise.all(value.map(visit))
      return items.every((item, index) => item === value[index]) ? value : items
    }
    if (!value || typeof value !== 'object') return value
    const part = value as Record<string, Json>
    if (typeof part.mediaType === 'string' && typeof part.raw === 'string' && imageMediaType(part.mediaType)) {
      const image = await fittedImage(part.raw, bound)
      return image ? {...part, ...image} : value
    }
    const entries = await Promise.all(Object.entries(part).map(async ([key, item]) => [key, await visit(item)] as const))
    return entries.every(([key, item]) => item === part[key]) ? value : Object.fromEntries(entries)
  }
  return await visit(input as Json) as T
}
