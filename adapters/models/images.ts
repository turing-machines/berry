import {createHash} from 'node:crypto'
import type {Json} from '../../machine/memory/value.ts'
import {fitImage, imageDimensions, imageMediaType} from '../images/image.ts'

// Every request resends every image it carries, and a model sees no more than
// about two thousand pixels on a side. An image beyond either bound is sent as
// a JPEG within both; one within them is sent exactly. The prepared request
// in History keeps the original, and the same image always yields the same
// bytes, so a retried or recovered request sends what the first one did.
export const wireImage = Object.freeze({bytes: 1_048_576, edge: 2048})

type Wire = Readonly<{mediaType: string; data: string}>
// One conversation sends the same images on every turn; each is fitted once.
const fitted = new Map<string, Promise<Wire | undefined>>()

async function fit(data: string): Promise<Wire | undefined> {
  const bytes = Buffer.from(data, 'base64')
  try {
    const {width, height} = await imageDimensions(bytes)
    if (bytes.length <= wireImage.bytes && Math.max(width, height) <= wireImage.edge) return undefined
    const image = await fitImage(bytes, wireImage.bytes, wireImage.edge)
    return {mediaType: image.mediaType, data: image.bytes.toString('base64')}
  } catch {return undefined} // The provider judges bytes this owner cannot decode.
}

function fittedImage(mediaType: string, data: string): Promise<Wire | undefined> {
  if (!imageMediaType(mediaType)) return Promise.resolve(undefined)
  const key = createHash('sha256').update(data).digest('hex')
  let pending = fitted.get(key)
  if (!pending) {
    pending = fit(data)
    fitted.set(key, pending)
    if (fitted.size > 32) fitted.delete(fitted.keys().next().value!)
  }
  return pending
}

// The image parts of a Chat Completions or Messages request body, fitted in parallel.
export async function fitWireImages<T extends Json>(body: T): Promise<T> {
  const visit = async (value: Json): Promise<Json> => {
    if (Array.isArray(value)) {
      const items = await Promise.all(value.map(visit))
      return items.every((item, index) => item === value[index]) ? value : items
    }
    if (!value || typeof value !== 'object') return value
    const part = value as Record<string, Json>
    const url = part.type === 'image_url' && (part.image_url as Record<string, Json> | undefined)?.url
    const data = typeof url === 'string' ? /^data:([^;,]+);base64,(.*)$/s.exec(url) : null
    if (data) {
      const image = await fittedImage(data[1]!, data[2]!)
      return image ? {...part, image_url: {...part.image_url as Record<string, Json>, url: `data:${image.mediaType};base64,${image.data}`}} : value
    }
    const source = part.type === 'image' ? part.source as Record<string, Json> | undefined : undefined
    if (source?.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string') {
      const image = await fittedImage(source.media_type, source.data)
      return image ? {...part, source: {...source, media_type: image.mediaType, data: image.data}} : value
    }
    const entries = await Promise.all(Object.entries(part).map(async ([key, item]) => [key, await visit(item)] as const))
    return entries.every(([key, item]) => item === part[key]) ? value : Object.fromEntries(entries)
  }
  return await visit(body) as T
}
