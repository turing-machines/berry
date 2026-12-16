import {filePartFields} from '../../runtime/memory/file.ts'
import {resultObject} from '../../runtime/linking/contract.ts'
import {WebError, webURL} from '../http/web-url.ts'
import {createHash} from 'node:crypto'
import type {Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {ContractDefinition} from '../../runtime/linking/contract.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Logger} from '../../utils/log.ts'
import {referenceSchema, type Reference} from '../../runtime/memory/reference.ts'
import {httpFailure, PublicHttp, type WebReader, type WebStream} from '../http/client.ts'
import {requestExecutor, type WebOperation} from './request-executor.ts'
import {mediaType} from './html.ts'

const timeout = 120000, responseBytes = 65536
const url = {type: 'string', minLength: 1} as const

// Only an explicitly imported transfer receives file or network access.
// Control records the original outcome. An interrupted PUT has no safe replay.
export function webTransfers(http: WebReader & WebStream = new PublicHttp(), log?: Logger) {
  function bind(kind: string, contract: ContractDefinition, retain: boolean, transfer: WebOperation): readonly [string, BindingDefinition] {
    const requirement = new Content({kind}, 1024)
    return [requirement.ref, {id: kind, body: {kind, timeout, responseBytes}, ...contract,
      ...(retain && {imports: {'content_retain': 'content_retain'}}), executor: requestExecutor(timeout, transfer, log)}]
  }
  const upload = bind('web.upload', {
    description: 'PUT a supplied file to its authorized public HTTPS destination. Returns the original HTTP receipt.',
    input: {type: 'object', required: ['url', 'file'], additionalProperties: false, properties: {url, file: referenceSchema}},
    output: resultObject({file: referenceSchema, sha256: {type: 'string'}, bytes: {type: 'integer'}, status: {type: 'integer'}, accepted: {type: 'boolean'}}),
  }, false, async (ctx, signal) => {
    let dispatched = false
    try {
      const input = ctx.input as {url: string; file: Reference}
      if (webURL(input.url).protocol !== 'https:') throw new WebError('invalid_url', 'Upload requires a public HTTPS URL.')
      const source = await ctx.content.open(input.file.$ref, signal)
      // Check the complete retained stream before a remote peer can receive a
      // prefix. A corrupt last page must refuse the whole transfer.
      const hash = createHash('sha256')
      let bytes = 0
      for await (const page of source.read(0, source.bytes, signal)) {
        bytes += page.byteLength
        hash.update(page)
      }
      if (bytes !== source.bytes || 'sha256:' + hash.digest('hex') !== source.sha256)
        throw new WebError('invalid_source', 'Upload source failed its size or digest check. Restore the original file before uploading.')
      const reply = await http.read(input.url, responseBytes, signal, {method: 'PUT', redirects: false,
        headers: {'content-type': source.mediaType, 'content-length': String(source.bytes)}, body: source.read(0, source.bytes, signal),
        dispatch: async () => {signal.throwIfAborted(); dispatched = true}})
      const accepted = reply.status >= 200 && reply.status < 300
      return {status: accepted ? 'completed' : 'failed', value: {file: input.file, sha256: source.sha256, bytes: source.bytes,
        ...(accepted ? {status: reply.status} : httpFailure(reply)), accepted, ...(reply.headers.etag && {etag: reply.headers.etag})}}
    } catch (error) {
      if (dispatched) return {status: 'unknown', value: {error: 'The upload has no confirmed response. Verify the destination before repeating the upload.'}}
      throw error
    }
  })
  const download = bind('web.download', {
    description: 'Download a public HTTP(S) file into the calling session and return its retained file operand and final URL. Requires content_retain.',
    input: {type: 'object', required: ['url', 'filename'], additionalProperties: false,
      properties: {url, filename: {type: 'string', minLength: 1, maxLength: 255}}},
    output: resultObject({...filePartFields, sha256: {type: 'string'}, url: {type: 'string'}}),
  }, true, async (ctx, signal, retaining) => {
    const {url, filename} = ctx.input as {url: string; filename: string}
    return http.stream<Outcome>(url, signal, async (head, body) => {
      if (head.status < 200 || head.status >= 300) return {status: 'failed', value: httpFailure(head)}
      const type = mediaType(head).essence
      retaining()
      const file = await ctx.content.retain(body, {filename, mediaType: type}, signal)
      const {sha256} = await ctx.content.open(file.file.$ref, signal)
      return {status: 'completed', value: {...file, sha256, url: head.url}}
    })
  })
  return [upload, download]
}
