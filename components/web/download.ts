import type {BindingContext} from '../contracts.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {readFile, retainFile} from '../../machine/files.ts'
import {isObject} from '../../utils/object.ts'
import {webFailure, type WebStream} from '../../adapters/http/client.ts'

export const downloadLimits = Object.freeze({timeout: 120000})

// Anonymous HTTP bytes use the same public-address/redirect policy as Web fetch.
// A file of any size streams into Content as it arrives; none is held whole.
// Content owns files; component-scoped State retains the original successful
// read. Recovery can repeat this GET, never the operation that produced its URL.
export function downloadTool(installation: string, http: WebStream, {content, state}: BindingContext): Binding {
  if (!content.retain) throw new Error('Web downloads require incremental Content admission')
  const retain = content.retain.bind(content)
  const definition = {name: `${installation}.download`, description: 'Download one complete public HTTP(S) file of any size into retained Content. Returns a file reference and digest, never inline bytes. Accepts a direct URL from the user or an original resource result; does not run generation, discover private assets, use cookies or credentials. Private/local addresses and unsafe redirects are refused. A resumed successful call returns its retained file without downloading again. Use the retained-file reader or exporter for subsequent processing.',
    input: {type: 'object' as const, properties: {url: {type: 'string' as const}, filename: {type: 'string' as const, description: 'A filename of 1–255 characters, without path separators or control characters.'}}, required: ['url', 'filename'], additionalProperties: false},
    output: {type: 'object' as const}}
  const version = address({implementation: 'web-download-v1', definition, limits: downloadLimits})
  const execute: Tool['execute'] = async (args, call) => {
    validateInput(definition, args)
    call.signal.throwIfAborted()
    const input = args as {url: string; filename: string}, inputHash = address(input)
    readFile({type: 'file', format: 'chunked', bytes: 0, sha256: 'sha256:' + '0'.repeat(64),
      filename: input.filename, mediaType: 'application/octet-stream', chunks: []})
    const key = address({version, operation: call.attempt?.id ?? call.id})
    const accepted = (value: Json): ToolResult | undefined => {
      if (value === null) return undefined
      if (!isObject(value) || value.input !== inputHash || !isObject(value.result)) throw new Error('Download does not match its retained request')
      return {isError: false, content: value.result}
    }
    const original = await state.get('downloads', key), known = accepted(original.value)
    if (known) return known
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(downloadLimits.timeout)])
    // A failure to retain is Content's, not the web's: it is not a transfer to repeat.
    const failures = new WeakSet<object>()
    const store = (value: Json) => retain(value).catch((error: unknown) => {if (error && typeof error === 'object') failures.add(error); throw error})
    let received
    try {
      received = await http.stream(input.url, signal, async (head, body) => {
        if (head.status < 200 || head.status >= 300) return {status: head.status}
        return {retained: await retainFile(store, body, {mediaType: head.headers['content-type'] ?? 'application/octet-stream', filename: input.filename}, signal)}
      })
    } catch (error) {
      if (error && typeof error === 'object' && failures.has(error)) throw error
      call.signal.throwIfAborted()
      const content = webFailure(error, signal)
      return {isError: true, content, ...(['transport_error', 'timeout'].includes(content.error.type)
        ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})}
    }
    if (!('retained' in received)) return {isError: true, content: {error: 'Download returned an unsuccessful HTTP status', status: received.status},
      ...([408, 429, 502, 503, 504].includes(received.status) ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})}
    const {file, manifest} = received.retained
    const result = {file, bytes: manifest.bytes, sha256: manifest.sha256, mediaType: manifest.mediaType, filename: manifest.filename}
    try {return accepted((await state.set('downloads', key, original.version, {input: inputHash, result}, call.signal)).value)!}
    catch (error) {
      const retained = accepted((await state.get('downloads', key)).value)
      if (retained) return retained
      throw error
    }
  }
  return {id: definition.name, version, tool: {definition, execute, recover: execute}}
}
