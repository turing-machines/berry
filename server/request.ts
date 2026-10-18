import type { IncomingMessage } from 'node:http'
import { isObject } from '../utils/object.ts'
import {MediaType} from '../utils/media-type.ts'
import type { Json } from '../machine/memory/value.ts'
import {transferLimits} from './routes.ts'

export class HTTPError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export function object(value: unknown, keys: readonly string[]): Record<string, Json> {
  if (!isObject(value) || Object.keys(value).some(key => !keys.includes(key))) throw new HTTPError(400, 'Invalid request fields')
  return value as Record<string, Json>
}

export async function bodyBytes(request: IncomingMessage, maximum: number = transferLimits.json): Promise<Uint8Array> {
  try {
    if (new MediaType(request.headers['content-type']).essence !== 'application/json'
      || request.headers['content-encoding'] !== undefined) throw new Error('Unsupported representation')
  } catch {throw new HTTPError(415, 'Expected uncompressed application/json')}
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += (chunk as Buffer).length
    if (bytes > maximum) throw new HTTPError(413, `Request body exceeds ${maximum} bytes`)
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export async function body(request: IncomingMessage): Promise<unknown> {
  const bytes = await bodyBytes(request)
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw new HTTPError(400, 'Invalid UTF-8 JSON') }
}
