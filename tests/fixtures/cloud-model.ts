import {createHash} from 'node:crypto'
import {GatewayClient, type GenerationProfile, type ChatSubmission, type OperationPage, type Observation} from '@berry/cloud-client/gateway'
import {CloudGeneration} from '../../components/openrouter/cloud-generation.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {plainDialect} from '../../adapters/models/dialect.ts'

export const enrollmentId = 'cf0e6d98-3ba5-4a42-8b8a-79ddc08f69e2'
export const profile: GenerationProfile = {profile: 'berry-cloud-chat-request-v1', revision: 'sha256:' + 'a'.repeat(64), service: 'text',
  model: 'fixture/text', rates: {input: '1', output: '2', request: '0'}, contextTokens: 8192, outputTokens: 1024,
  tools: true, structuredOutput: true, expiresAt: '2099-01-01T00:00:00.000Z'}
export const descriptor: GenerationDescriptor = {connection: 'cloud-text', version: profile.revision, provider: 'cloud', id: profile.model,
  operation: 'generation', input_modalities: ['text'], output_modalities: ['text'], interaction: 'request',
  context_length: profile.contextTokens, max_output_tokens: profile.outputTokens, tools: true, tool_choice: ['auto', 'none'], structured_output: true,
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: 1024}, temperature: {type: 'number', minimum: 0, maximum: 2}},
    required: ['max_output_tokens'], additionalProperties: false}, defaults: {max_output_tokens: 100}, pricing: null, funding: 'account-quota',
  source: 'controlled:cloud', observed_at: '2026-10-05'}
export const answer = {id: 'gen-controlled', model: profile.model, choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Observed original answer'}}],
  usage: {prompt_tokens: 12, completion_tokens: 4, prompt_tokens_details: {cached_tokens: 5}}}
export function receipt(request: ChatSubmission, body: unknown = answer, state: 'complete' | 'incomplete' | 'pending' | 'cancelled' | 'error' = 'complete'): OperationPage {
  const observations: Observation[] = ['pending', 'cancelled'].includes(state) ? [] : [
    {sequence: 1, kind: 'transport', providerId: null, detail: {status: state === 'error' ? 400 : 200, format: 'json'}, bodyBase64: ''},
    {sequence: 2, kind: 'chunk', providerId: 'gen-controlled', detail: {}, bodyBase64: Buffer.from(JSON.stringify(body)).toString('base64')},
    {sequence: 3, kind: 'result', providerId: 'gen-controlled', detail: {replayComplete: state !== 'incomplete', success: state !== 'error'}, bodyBase64: ''},
  ]
  return {contract: 'berry-cloud-operation-v1', enrollmentId, id: request.id,
    requestHash: 'sha256:' + createHash('sha256').update(JSON.stringify(['berry-cloud-chat-v1', request.id, request.periodId, request.serviceRevision, request.input])).digest('hex'),
    periodId: 'cf0e6d98-3ba5-4a42-8b8a-79ddc08f69e3', phase: state === 'cancelled' ? 'cancelled' : 'dispatched',
    credits: {reserved: '24576', charged: null}, after: observations.at(-1)?.sequence ?? 0, hasMore: false, observations}
}
export function resource(send: typeof fetch, options: {origin?: string; credential?: () => Promise<string>; identity?: string} = {}) {
  return new CloudGeneration(descriptor, profile, new GatewayClient(options.origin ?? 'https://cloud.example', enrollmentId,
    options.credential ?? (async () => 'x'.repeat(43)), send), {identity: options.identity ?? 'original-cloud-account'}, plainDialect)
}
