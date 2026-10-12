import type {BindingContext} from '../contracts.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {readFile, retainFile} from '../../machine/files.ts'
import {isObject} from '../../utils/object.ts'
import {webFailure, type WebReader} from '../../adapters/http/client.ts'

export const downloadLimits = Object.freeze({bytes: 256 * 1024 * 1024, timeout: 120000})

// Anonymous HTTP bytes use the same public-address/redirect policy as Web fetch.
// Content owns files; component-scoped State retains the original successful
// read. Recovery can repeat this GET, never the operation that produced its URL.
export function downloadTool(installation: string, http: WebReader, {content, state}: BindingContext): Binding {
  if (!content.retain) throw new Error('Web downloads require incremental Content admission')
  const retain = content.retain.bind(content)
  const definition = {name: `${installation}.download`, description: 'Download one complete public HTTP(S) file, up to 256 MiB, into retained Content. Returns a file reference and digest, never inline bytes. Accepts a direct URL from the user or an original resource result; does not run generation, discover private assets, use cookies or credentials. Private/local addresses and unsafe redirects are refused. A resumed successful call returns its retained file without downloading again. Use the retained-file reader or exporter for subsequent processing.',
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
    let response
    try {response = await http.read(input.url, downloadLimits.bytes, signal)}
    catch (error) {
      call.signal.throwIfAborted()
      const content = webFailure(error, signal)
      return {isError: true, content, ...(['transport_error', 'timeout'].includes(content.error.type)
        ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})}
    }
    if (response.status < 200 || response.status >= 300) return {isError: true, content: {error: 'Download returned an unsuccessful HTTP status', status: response.status},
      ...([408, 429, 502, 503, 504].includes(response.status) ? {retry: {kind: 'transient' as const, mode: 'recover' as const}} : {})}
    if (response.bytes.length > downloadLimits.bytes) throw new Error('Download exceeded its byte allowance')
    const mediaType = response.headers['content-type'] ?? 'application/octet-stream'
    const {file, manifest} = await retainFile(retain, (async function* () {yield response.bytes})(), {mediaType, filename: input.filename}, signal)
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
