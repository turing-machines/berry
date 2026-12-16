/// <reference path="./busboy.d.ts" />
import type {IncomingMessage} from 'node:http'
import type {Readable} from 'node:stream'
import Busboy from 'busboy'
import type {Attachment} from '../runtime/memory/attachment.ts'
import {fileByteLimit} from '../runtime/memory/file.ts'
import {isObject} from '../utils/object.ts'
import {HTTPError, readBody} from './request.ts'

// The first part selects the original command and file slots. Each following
// body is consumed with backpressure by the same start/send owner. A missing
// boundary, extra file or interrupted source can never accept the command.
export async function attachmentBody(request: IncomingMessage, limit: number, signal: AbortSignal, prefix?: Buffer[]) {
  const invalid = () => new HTTPError(400, 'Invalid attachment upload')
  if (request.headers['content-encoding'] !== undefined) throw invalid()
  let parser: ReturnType<typeof Busboy>
  try {parser = Busboy({headers: request.headers, defParamCharset: 'utf8', limits: {fieldSize: limit, fields: 1, fileSize: fileByteLimit + 1}})}
  catch {throw invalid()}
  const head = Promise.withResolvers<unknown>(), streams = new Set<Readable>(), pending: Attachment[] = []
  let changed = Promise.withResolvers<void>(), specs: unknown[] | undefined, count = 0, ended = false, failure: Error | undefined
  const wake = () => {changed.resolve(); changed = Promise.withResolvers<void>()}
  let captured = 0
  const capture = (chunk: Buffer) => {
    captured += chunk.length
    if (captured > limit + 2 * request.readableHighWaterMark + 16384) fail()
    else prefix!.push(chunk)
  }
  const close = () => {
    request.removeListener('data', capture)
    signal.removeEventListener('abort', abort)
    request.removeListener('error', fail)
    request.unpipe(parser)
    for (const stream of streams) stream.destroy()
    streams.clear()
    parser.destroy()
    wake()
  }
  const fail = (error?: unknown) => {
    failure ??= error instanceof HTTPError || signal.aborted && error instanceof Error ? error : invalid()
    head.reject(failure)
    ended = true
    close()
  }
  const abort = () => fail(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, {once: true})
  request.on('error', fail)
  parser.on('error', fail)
  for (const event of ['filesLimit', 'fieldsLimit', 'partsLimit']) parser.on(event, fail)
  parser.on('field', (name, value, info) => {
    try {
      if (specs || name !== 'command' || info.valueTruncated || Buffer.byteLength(value) > limit) throw invalid()
      const message = readBody(Buffer.from(value))
      if (!isObject(message) || !Object.hasOwn(message, 'command') || !Array.isArray(message.files) || !message.files.length) throw invalid()
      specs = message.files
      // Ingress needs the authenticated command to select a coordinator. Keep
      // only the prefix already read; the original file stream stays paused.
      if (prefix) {
        request.pause()
        request.unpipe(parser)
        request.removeListener('data', capture)
      }
      head.resolve(message.command)
    } catch (error) {fail(error)}
  })
  parser.on('file', (name, source) => {
    source.on('error', fail)
    source.once('limit', fail)
    source.once('close', () => streams.delete(source))
    streams.add(source)
    const spec = specs?.[count]
    if (name !== String(count++) || !isObject(spec) || typeof spec.at !== 'string'
      || typeof spec.filename !== 'string' || typeof spec.mediaType !== 'string'
      || spec.bytes !== undefined && typeof spec.bytes !== 'number'
      || spec.sha256 !== undefined && typeof spec.sha256 !== 'string') {fail(); return}
    pending.push({at: spec.at, filename: spec.filename, mediaType: spec.mediaType, source,
      ...(typeof spec.bytes === 'number' && {bytes: spec.bytes}), ...(typeof spec.sha256 === 'string' && {sha256: spec.sha256})})
    wake()
  })
  parser.once('close', () => {
    if (prefix && specs) return
    if (!specs || count !== specs.length) {fail(); return}
    ended = true
    wake()
  })
  if (prefix) request.on('data', capture)
  request.pipe(parser)
  const data = await head.promise
  async function* files(): AsyncGenerator<Attachment> {
    for (;;) {
      signal.throwIfAborted()
      if (failure) throw failure
      const next = pending.shift()
      if (next) {yield next; continue}
      if (ended) return
      await changed.promise
    }
  }
  return {data, files: files(), close}
}
