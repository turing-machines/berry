import {randomUUID} from 'node:crypto'
import type {BindingContext} from '../contracts.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'
import {address, byteDigest, type Json} from '../../machine/memory/value.ts'
import {fileBytes, readFile} from '../../machine/files.ts'
import {isObject} from '../../utils/object.ts'
import {webFailure, webURL, type WebReader} from '../../adapters/http/client.ts'

export const uploadLimits = Object.freeze({responseBytes: 64 * 1024, timeout: 120000})

// One granted public PUT over exact retained bytes. State owns original dispatch
// and response; Control owns pre-dispatch retries. Never replay an uncertain PUT
// merely because its remote storage semantics may be idempotent.
export function uploadTool(installation: string, http: WebReader, {state}: BindingContext): Binding {
  const definition = {name: `${installation}.upload`, description: 'PUT one exact retained file of any size to a supplied public HTTPS upload URL. Uses the file MIME type, no cookies or separate credentials, and never follows redirects. Only upload files authorized for that destination. Returns the original HTTP receipt and file digest, not inline bytes. A lost response leaves the upload uncertain; inspect the receiving resource before new work. Completed recovery is inert.',
    input: {type: 'object' as const, properties: {url: {type: 'string' as const}, file: {type: 'object' as const,
      properties: {$ref: {type: 'string' as const}}, required: ['$ref'], additionalProperties: false}}, required: ['url', 'file'], additionalProperties: false},
    output: {type: 'object' as const}}
  const version = address({implementation: 'web-upload', definition, limits: uploadLimits})
  const execute: Tool['execute'] = async (args, call) => {
    validateInput(definition, args)
    call.signal.throwIfAborted()
    const input = args as {url: string; file: {$ref: string}}
    if (webURL(input.url).protocol !== 'https:') throw new Error('File upload requires HTTPS')
    const inputHash = address(input), key = address({version, operation: call.attempt?.id ?? call.id})
    let held = await state.get('uploads', key)
    if (held.value !== null) {
      if (!isObject(held.value) || held.value.input !== inputHash) throw new Error('Upload does not match its retained request')
      if (isObject(held.value.result)) return held.value.result as unknown as ToolResult
      return {isError: true, content: {error: 'Original upload has no confirmed response; inspect the receiving resource. Nothing was resubmitted.', uploadUnknown: true}}
    }
    if (!call.memory) throw new Error('Upload requires an admitted retained file operand')
    const file = readFile(await call.memory.get(input.file.$ref))
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(uploadLimits.timeout)])
    // Validate the complete source before sending any bytes, then send it as a
    // second stream. No pass holds the file; its bytes never enter a Tool
    // result, State record, model request or process argv.
    const digest = byteDigest(), memory = call.memory
    let checked = 0
    for await (const chunk of fileBytes(memory, file, 0, file.bytes, signal)) {digest.update(chunk); checked += chunk.length}
    if (checked !== file.bytes || digest.finish() !== file.sha256) throw new Error('Upload source does not match its retained file digest')
    const body = fileBytes(memory, file, 0, file.bytes, signal)
    const claim = randomUUID()
    const save = async (value: Json) => {
      try {held = await state.set('uploads', key, held.version, value, call.signal)}
      catch (error) {
        const observed = await state.get('uploads', key)
        if (address(observed.value) !== address(value)) throw error
        held = observed
      }
    }
    let dispatched = false, result: ToolResult
    try {
      const response = await http.read(input.url, uploadLimits.responseBytes, signal, {method: 'PUT', redirects: false,
        headers: {'content-type': file.mediaType, 'content-length': String(file.bytes)}, body,
        dispatch: async () => {await save({input: inputHash, claim}); dispatched = true; signal.throwIfAborted()}})
      if (!dispatched) throw new Error('HTTP transport did not admit the upload dispatch')
      result = {isError: response.status < 200 || response.status >= 300,
        content: {file: input.file, bytes: file.bytes, sha256: file.sha256, status: response.status,
          accepted: response.status >= 200 && response.status < 300, ...(response.headers.etag ? {etag: response.headers.etag} : {})}}
    } catch (error) {
      call.signal.throwIfAborted()
      const failure = webFailure(error, signal)
      if (!dispatched) return {isError: true, content: failure,
        ...(['transport_error', 'timeout'].includes(failure.error.type) ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})}
      result = {isError: true, content: {...failure, uploadUnknown: true}}
    }
    await save({input: inputHash, claim, result: result as unknown as Json})
    return result
  }
  return {id: definition.name, version, tool: {definition, execute, recover: execute}}
}
