import type { IncomingMessage } from 'node:http'
import { isObject } from '../utils/object.ts'
import type { Json } from '../machine/memory/value.ts'

export class HTTPError extends Error {
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

export function object(value: unknown, keys: readonly string[]): Record<string, Json> {
  if (!isObject(value) || Object.keys(value).some(key => !keys.includes(key))) throw new HTTPError(400, 'Invalid request fields')
  return value as Record<string, Json>
}

export async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json'
    || request.headers['content-encoding'] !== undefined) throw new HTTPError(415, 'Expected uncompressed application/json')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += (chunk as Buffer).length
    if (bytes > 8_388_608) throw new HTTPError(413, 'Request body exceeds 8 MiB')
    chunks.push(chunk as Buffer)
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw new HTTPError(400, 'Invalid UTF-8 JSON') }
}
