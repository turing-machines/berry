import {resultObject} from '../../runtime/linking/contract.ts'
import type {PublicHttp} from '../http/client.ts'
import {discoverOAuthResource} from '../oauth/discovery.ts'
import {failure} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {Logger} from '../../utils/log.ts'

// The operator lends public metadata discovery independently of any selected
// MCP account. Both GETs use the placement's address and redirect policy.
export function mcpDiscovery(http: Pick<PublicHttp, 'read' | 'stream'>, log?: Logger): readonly [string, BindingDefinition] {
  const kind = 'mcp.discover'
  return [new Content({kind}, 1024).ref, {id: kind, body: {kind, transport: 'public-https'},
    description: 'Inspect a public HTTPS MCP endpoint for its OAuth resource, authorization servers and supported scopes.',
    output: resultObject({resource: {type: 'string'}, authorization_servers: {type: 'array'}, scopes_supported: {type: 'array'}}),
    input: {type: 'object', required: ['url'], additionalProperties: false, properties: {url: {type: 'string', maxLength: 8192}}},
    executor: {async execute(ctx) {
      const {url} = ctx.input as {url: string}
      const observe = async () => {
        if (new URL(url).protocol !== 'https:') throw new Error('Public MCP discovery requires HTTPS')
        // The first response may be an indefinite SSE stream. Its challenge
        // is in the headers; only the metadata document needs a body.
        const metadata = await discoverOAuthResource(url, ctx.signal, async (input, init) => {
          const response = await http.read(String(input), 65536, init!.signal!, {redirects: false, headers: {accept: 'application/json'}})
          return new Response(response.bytes.length ? Uint8Array.from(response.bytes) : null, {status: response.status, headers: response.headers})
        }, log, (input, init) => http.stream(String(input), init!.signal!, async head =>
          new Response(null, {status: head.status, headers: head.headers}),
        {redirects: false, authenticationChallenge: true, headers: {accept: 'application/json, text/event-stream'}}))
        return {resource: metadata.resource, authorization_servers: metadata.authorization_servers!, scopes_supported: metadata.scopes_supported ?? []}
      }
      log?.emit('trace', kind, {callId: ctx.id})
      try {return {status: 'completed', value: await observe()}}
      catch (error) {ctx.signal.throwIfAborted(); return {status: 'failed', value: failure(error)}}
    }}}]
}
