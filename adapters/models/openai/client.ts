import OpenAI from 'openai'
import {boundedResponse} from '../../http/bounded-response.ts'

export const openAIEndpoint = 'https://api.openai.com/v1'

export function openAIClient(key: string, path: string, bytes: number, send: typeof fetch) {
  return new OpenAI({apiKey: key, adminAPIKey: null, organization: null, project: null, baseURL: openAIEndpoint,
    logLevel: 'off', maxRetries: 0, fetch: async (input, init) => {
      if (String(input instanceof Request ? input.url : input) !== openAIEndpoint + path || init?.method !== 'POST') throw new Error('Unexpected OpenAI operation')
      const response = await send(input, {...init, redirect: 'error', headers: {
        authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: path === '/responses' ? 'text/event-stream' : 'application/json',
      }})
      if (path === '/responses' && response.ok) return response
      return boundedResponse(response, bytes, 'OpenAI response exceeds capacity')
    }})
}
