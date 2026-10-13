import {Client, type Request, type RequestMethod, type RequestOptions, type ResultTypeMap, type StandardSchemaV1} from '@modelcontextprotocol/client'
import {ResultSchema} from '@modelcontextprotocol/core'

// Keep the SDK's negotiation, parameter headers and correlation. Berry validates
// Tool output after retaining the reply: a malformed result can follow an effect
// and must not disappear behind an SDK validation exception. Other methods keep
// their normal SDK schemas. Explicit Tool definitions also disable SDK retries.
export class MCPClient extends Client {
  override request<M extends RequestMethod>(request: {method: M; params?: Record<string, unknown>}, options?: RequestOptions): Promise<ResultTypeMap[M]>
  override request<T extends StandardSchemaV1>(request: Request, schema: T, options?: RequestOptions): Promise<StandardSchemaV1.InferOutput<T>>
  override request(request: Request, schemaOrOptions?: StandardSchemaV1 | RequestOptions, options?: RequestOptions): Promise<unknown> {
    if (schemaOrOptions && '~standard' in schemaOrOptions) return super.request(request, schemaOrOptions, options)
    if (request.method === 'tools/call') return super.request(request, ResultSchema, schemaOrOptions)
    return super.request(request as {method: RequestMethod; params?: Record<string, unknown>}, schemaOrOptions)
  }
}
