import OpenAI from 'openai'
import {boundedResponse} from '../../http/bounded-response.ts'
import type {Logger} from '../../../utils/log.ts'
import {openRouterAdmission} from './admission.ts'

export const endpoint = 'https://openrouter.ai/api/v1'
const destination = new URL(endpoint)

// The SDK unwraps error.error and drops its siblings. Only an original error
// envelope without generation evidence can identify a gateway admission refusal.
class OpenRouterClient extends OpenAI {
  protected override makeStatusError(status: number, body: object, message: string | undefined, headers: Headers) {
    const error = super.makeStatusError(status, body, message, headers)
    return Object.assign(error, {admission: openRouterAdmission(status, body, headers)})
  }
}

// The supplied access selects one provider and credential. SDK environment
// defaults, custom headers and redirects cannot widen or replace that selection.
// Operation-specific paths, payload bounds and outcome interpretation stay with
// the operation adapter; this owner supplies only the common JSON transport.
export function openRouterClient(key: string, send: typeof fetch,
  options: Readonly<{timeout: number; metadata?: true; operation?: Readonly<{path: string; responseBytes: number; stream?: true}>}>, log?: Logger): OpenAI {
  if (!key) throw new Error('OpenRouter API key is required')
  if (!Number.isSafeInteger(options.timeout) || options.timeout < 1) throw new Error('Invalid OpenRouter request timeout')
  const metadata = options.metadata === true
  const operation = options.operation
  if (operation && (!Number.isSafeInteger(operation.responseBytes) || operation.responseBytes < 1)) throw new Error('Invalid response byte limit')
  return new OpenRouterClient({apiKey: key, adminAPIKey: null, organization: null, project: null, webhookSecret: null,
    baseURL: endpoint, maxRetries: 0, timeout: options.timeout, logLevel: 'off', fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== destination.origin || !url.pathname.startsWith(destination.pathname + '/') || url.username || url.password) {
        throw new Error('Unexpected OpenRouter destination')
      }
      // Build headers from this explicit selection, not from SDK-generated
      // headers: OPENAI_CUSTOM_HEADERS can otherwise replace Authorization too.
      const headers = new Headers({authorization: 'Bearer ' + key, accept: operation?.stream ? 'text/event-stream' : 'application/json', 'content-type': 'application/json'})
      if (metadata) headers.set('X-OpenRouter-Metadata', 'enabled')
      if (operation && (url.href !== endpoint + operation.path || init?.method !== 'POST')) throw new Error('Unexpected OpenRouter operation')
      const response = await send(input, {...init, headers, redirect: 'error'})
      if (!operation || operation.stream && response.ok) return response
      return boundedResponse(response, operation.responseBytes, 'OpenRouter response exceeds byte capacity', log)
    }})
}
