import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

import { blobId, blockId, headName, provenance, type HeadName } from '../core/block.ts'
import { isRecord, json, type JsonValue } from '../core/codec.ts'
import { BerryError, invariant } from '../core/fault.ts'
import { messagePart } from '../core/message.ts'
import type { Machine } from '../machine/machine.ts'
import { EventLog } from './events.ts'

export type HttpOptions = Readonly<{
  maxJsonBytes?: number
  maxBlobBytes?: number
  syncPollMs?: number
  maxWaitMs?: number
  corsOrigin?: string
  token?: string
}>

export class BerryHttp {
  readonly machine: Machine
  readonly events: EventLog
  readonly server: Server

  private readonly maxJsonBytes: number
  private readonly maxBlobBytes: number
  private readonly syncPollMs: number
  private readonly maxWaitMs: number
  private readonly corsOrigin: string
  private readonly token: string | undefined

  constructor(machine: Machine, events = new EventLog(), options: HttpOptions = {}) {
    this.machine = machine
    this.events = events
    this.maxJsonBytes = options.maxJsonBytes ?? 1_048_576
    this.maxBlobBytes = options.maxBlobBytes ?? 25 * 1_048_576
    this.syncPollMs = options.syncPollMs ?? 100
    this.maxWaitMs = options.maxWaitMs ?? 30_000
    this.corsOrigin = options.corsOrigin ?? '*'
    this.token = options.token
    this.server = createServer((request, response) => void this.handle(request, response))
  }

  async listen(port = 0, host = '127.0.0.1'): Promise<Readonly<{ host: string; port: number }>> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(port, host, () => {
        this.server.off('error', reject)
        resolve()
      })
    })
    const address = this.server.address()
    invariant(address !== null && typeof address !== 'string', 'invalid_server_address')
    return Object.freeze({ host, port: address.port })
  }

  async close(): Promise<void> {
    this.events.close()
    if (!this.server.listening) return
    await new Promise<void>((resolve, reject) => this.server.close((error) => error === undefined ? resolve() : reject(error)))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.headers(response)
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    request.once('aborted', abort)
    response.once('close', abort)
    try {
      await this.route(request, response, controller.signal)
    } catch (error) {
      this.failure(response, error)
    } finally {
      request.off('aborted', abort)
      response.off('close', abort)
    }
  }

  private async route(request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://berry.local')
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (request.method === 'GET' && url.pathname === '/health') {
      this.send(response, 200, { status: 'ok' })
      return
    }
    this.authorize(request)
    if (request.method === 'GET' && url.pathname === '/v1/heads') {
      this.send(response, 200, { heads: await this.machine.readHeads() as unknown as JsonValue })
      return
    }
    if (segments[0] === 'v1' && segments[1] === 'heads' && segments[2] !== undefined) {
      const name = headName(segments[2])
      if (request.method === 'GET' && segments.length === 3) {
        const head = await this.machine.readHead(name)
        invariant(head !== undefined, 'head_unavailable')
        this.send(response, 200, { head: head as unknown as JsonValue })
        return
      }
      if (request.method === 'POST' && segments[3] === 'messages' && segments.length === 4) {
        const value = await this.jsonBody(request)
        invariant(isRecord(value) && Array.isArray(value.parts), 'invalid_message_input')
        invariant(Object.keys(value).every((key) => key === 'parts' || key === 'interrupt'), 'invalid_message_input')
        invariant(value.interrupt === undefined || typeof value.interrupt === 'boolean', 'invalid_message_input')
        const parts = value.parts.map(messagePart)
        const block = await this.machine.admitMessage(
          name,
          parts,
          provenance('adapter', { transport: 'http' }),
          value.interrupt !== false,
        )
        this.send(response, 202, { block })
        return
      }
      if (request.method === 'POST' && segments[3] === 'blobs' && segments.length === 4) {
        const bytes = await body(request, this.maxBlobBytes)
        invariant(bytes.byteLength > 0, 'empty_blob')
        const mediaType = contentType(request.headers['content-type'])
        const block = await this.machine.admitBlob(
          name,
          bytes,
          mediaType,
          provenance('adapter', { transport: 'http' }),
          url.searchParams.get('interrupt') !== 'false',
        )
        this.send(response, 202, { block })
        return
      }
      if (request.method === 'POST' && segments[3] === 'interrupt' && segments.length === 4) {
        await emptyBody(request, this.maxJsonBytes)
        await this.machine.interrupt(name)
        this.send(response, 200, { head: name })
        return
      }
      if (request.method === 'GET' && segments[3] === 'sync' && segments.length === 4) {
        await this.sync(response, name, url, signal)
        return
      }
      if (request.method === 'GET' && segments[3] === 'events' && segments.length === 4) {
        const afterValue = url.searchParams.get('after')
        if (afterValue === null) {
          this.send(response, 200, { cursor: this.events.current(), events: [] })
          return
        }
        const after = integer(afterValue, 0)
        const wait = Math.min(integer(url.searchParams.get('wait'), 25_000), this.maxWaitMs)
        const events = await this.events.wait(name, after, wait, signal)
        if (signal.aborted) return
        this.send(response, 200, { cursor: this.events.current(), events: events as unknown as JsonValue })
        return
      }
    }
    if (request.method === 'GET' && segments[0] === 'v1' && segments[1] === 'blocks' && segments[2] !== undefined && segments.length === 3) {
      const block = await this.machine.readBlock(blockId(segments[2]))
      invariant(block !== undefined, 'missing_block')
      this.send(response, 200, { block: block as unknown as JsonValue })
      return
    }
    if (request.method === 'GET' && segments[0] === 'v1' && segments[1] === 'blobs' && segments[2] !== undefined && segments.length === 3) {
      const bytes = await this.machine.readBlob(blobId(segments[2]))
      invariant(bytes !== undefined, 'missing_blob')
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.byteLength })
      response.end(bytes)
      return
    }
    throw new BerryError('route_not_found')
  }

  private async sync(response: ServerResponse, name: HeadName, url: URL, signal: AbortSignal): Promise<void> {
    const afterValue = url.searchParams.get('after')
    const after = afterValue === null ? undefined : blockId(afterValue)
    const epoch = optionalInteger(url.searchParams.get('epoch'))
    const queue = optionalInteger(url.searchParams.get('queue'))
    const wait = Math.min(integer(url.searchParams.get('wait'), 25_000), this.maxWaitMs)
    const deadline = Date.now() + wait
    let head = await this.machine.readHead(name)
    invariant(head !== undefined, 'head_unavailable')
    while (
      wait > 0
      && after === head.tip
      && (epoch === undefined || epoch === head.epoch)
      && (queue === undefined || queue === head.inputQueue.length)
      && !signal.aborted
      && Date.now() < deadline
    ) {
      await delay(Math.min(this.syncPollMs, deadline - Date.now()))
      head = await this.machine.readHead(name)
      invariant(head !== undefined, 'head_unavailable')
    }
    if (signal.aborted) return
    const blocks = await this.machine.readPath(name, after)
    const config = await this.machine.readConfig(name)
    this.send(response, 200, {
      head: head as unknown as JsonValue,
      blocks: blocks as unknown as JsonValue,
      config: config as unknown as JsonValue,
    })
  }

  private async jsonBody(request: IncomingMessage): Promise<JsonValue> {
    const bytes = await body(request, this.maxJsonBytes)
    try {
      return json(JSON.parse(new TextDecoder().decode(bytes)))
    } catch {
      throw new BerryError('invalid_json_body')
    }
  }

  private headers(response: ServerResponse): void {
    response.setHeader('access-control-allow-origin', this.corsOrigin)
    response.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS')
    response.setHeader('access-control-allow-headers', 'authorization,content-type')
    response.setHeader('cache-control', 'no-store')
  }

  private authorize(request: IncomingMessage): void {
    if (this.token === undefined) return
    invariant(request.headers.authorization === `Bearer ${this.token}`, 'unauthorized')
  }

  private send(response: ServerResponse, status: number, value: JsonValue): void {
    const bytes = Buffer.from(JSON.stringify(value))
    response.writeHead(status, { 'content-type': 'application/json', 'content-length': bytes.byteLength })
    response.end(bytes)
  }

  private failure(response: ServerResponse, error: unknown): void {
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : undefined)
      return
    }
    const fault = error instanceof BerryError ? error.fault : { code: 'internal_fault' }
    const status = fault.code === 'unauthorized' ? 401
      : fault.code === 'route_not_found' || fault.code === 'head_unavailable' || fault.code === 'missing_block' || fault.code === 'missing_blob'
      ? 404
      : fault.code === 'body_too_large' ? 413 : error instanceof BerryError ? 400 : 500
    this.send(response, status, { fault })
  }
}

async function body(request: IncomingMessage, limit: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.byteLength
    invariant(size <= limit, 'body_too_large', { limit })
    chunks.push(bytes)
  }
  return Uint8Array.from(Buffer.concat(chunks))
}

async function emptyBody(request: IncomingMessage, limit: number): Promise<void> {
  invariant((await body(request, limit)).byteLength === 0, 'unexpected_body')
}

function contentType(value: string | undefined): string {
  invariant(typeof value === 'string', 'missing_media_type')
  const type = value.split(';', 1)[0]!.trim()
  invariant(type.length > 0, 'missing_media_type')
  return type
}

function integer(value: string | null, fallback: number): number {
  if (value === null) return fallback
  const parsed = Number(value)
  invariant(Number.isSafeInteger(parsed) && parsed >= 0, 'invalid_integer')
  return parsed
}

function optionalInteger(value: string | null): number | undefined {
  return value === null ? undefined : integer(value, 0)
}

async function delay(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) return
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
}
