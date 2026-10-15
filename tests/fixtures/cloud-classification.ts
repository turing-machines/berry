import type {ClassificationProfile} from '@berry/cloud-client/gateway'
import type {ClassificationDescriptor} from '../../machine/models/descriptor.ts'
import type {ClassificationInput} from '../../machine/models/classification.ts'

export const classificationProfile: ClassificationProfile = {profile: 'berry-cloud-classification-v1', revision: 'sha256:' + 'c'.repeat(64),
  service: 'models', model: 'typesafe/jev-1.13', rates: {input: '42', output: '0', request: '0'}, contextTokens: 32000, inputTokens: 64000,
  outputTokens: 28800, expiresAt: '2099-01-01T00:00:00.000Z'}
export const classificationDescriptor: ClassificationDescriptor = {connection: 'cloud-decisions', version: classificationProfile.revision, provider: 'cloud', id: classificationProfile.model,
  operation: 'classification', interaction: 'request', input_modalities: ['text'], output_modalities: ['decisions'],
  context_length: 32000, max_input_tokens: 64000, settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {},
  pricing: null, funding: 'account-quota', source: 'controlled:cloud', observed_at: '2026-10-06'}
export const classificationInput: ClassificationInput = {state: {text: 'Original complete evidence', fractional: 0.125}, questions: {
  accept: {type: 'noul', instructions: 'Does this meet the original criteria?'},
  route: {type: 'choice', instructions: 'Choose the appropriate route.', criteria: {self: 'Handle directly.', task: 'Delegate.'}},
  urgency: {type: 'score', instructions: 'Rate urgency.', criteria: ['Low', 'High']},
}}
export const classificationAnswer = {id: 'gen-controlled', model: 'typesafe/jev-1.13-20260917', provider: 'TypeSafe', answers: {
  accept: {type: 'noul', noul: 0.65},
  route: {type: 'choice', choice: 'self', probabilities: {self: 0.6, task: 0.4}, confidence: 0.2},
  urgency: {type: 'score', score: 0.75, probabilities: {'0': 0.25, '1': 0.75}, confidence: 0.5, legend: {'0': 'Low', '1': 'High'}},
}, usage: {input_tokens: 42, output_tokens: 7, cost: 0.000001764}}
