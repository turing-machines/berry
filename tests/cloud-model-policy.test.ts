import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectCloudModels} from '../scripts/cloud-model-policy.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

const roles = {generation: {request: 'openrouter-grok-4.7', stream: 'openrouter-grok-4.7-stream'}, toolSelection: {request: 'openrouter-gpt-6-luna', stream: 'openrouter-gpt-6-luna-stream'}, classification: 'openrouter-jev'}
const descriptors = describeModels([new OpenRouterComponent()]).models
const observed = () => ({
  'x-ai/grok-4.7': [{model_id: 'x-ai/grok-4.7', name: 'xAI | x-ai/grok-4.7-20260916', provider_name: 'xAI', tag: 'xai/zdr',
    context_length: 500000, max_completion_tokens: 450000, max_prompt_tokens: null,
    pricing: {prompt: '0.000002', completion: '0.000006', overrides: [{prompt: '0.000004', completion: '0.000012'}]}}],
  'typesafe/jev-1.13': [{model_id: 'typesafe/jev-1.13', name: 'TypeSafe | typesafe/jev-1.13-20260917', provider_name: 'TypeSafe', tag: 'typesafe',
    context_length: 262144, max_completion_tokens: 235929, max_prompt_tokens: 262144, pricing: {prompt: '0.000000042', completion: '0'}}],
})

test('Cloud release projects selected roles and reserves the highest supplier tariff without changing token plans', () => {
  const policy = projectCloudModels(roles, descriptors, observed())
  assert.equal(policy.generation.model, 'x-ai/grok-4.7')
  assert.equal(policy.generation.responseModel, 'x-ai/grok-4.7-20260916')
  assert.equal(policy.generation.reasoningEffort, 'medium')
  assert.equal(policy.generation.inputNanoPerToken, '4000')
  assert.equal(policy.generation.outputNanoPerToken, '12000')
  assert.equal(policy.generation.outputTokens, 131072)
  assert.deepEqual(policy.generation.reasoningEfforts, ['low', 'medium', 'high', 'xhigh'])
  assert.equal(policy.classification.model, 'typesafe/jev-1.13')
  assert.equal(policy.classification.outputTokens, 131072, 'The public contract bounds a supplier ceiling of 235929')
  assert.equal(policy.classification.inputNanoPerToken, '42')
  assert.ok(!JSON.stringify(policy).includes('credits'))
})

test('Cloud release refuses changed costs, missing pinned routes and ambiguous classification before publication', () => {
  const prices = observed(); prices['x-ai/grok-4.7'][0]!.pricing.overrides[0]!.prompt = '0.000005'
  assert.throws(() => projectCloudModels(roles, descriptors, prices), /tariffs/)
  const route = observed(); route['x-ai/grok-4.7'][0]!.tag = 'xai'
  assert.throws(() => projectCloudModels(roles, descriptors, route), /endpoint/)
  const identity = observed(); identity['x-ai/grok-4.7'][0]!.name = 'xAI | x-ai/another-model'
  assert.throws(() => projectCloudModels(roles, descriptors, identity), /identity/)
  const decisions = observed(); decisions['typesafe/jev-1.13'].push({...decisions['typesafe/jev-1.13'][0]!, tag: 'another'})
  assert.throws(() => projectCloudModels(roles, descriptors, decisions), /endpoint/)
  assert.throws(() => projectCloudModels({...roles, generation: {...roles.generation, stream: 'openrouter-gpt-6-sol-stream'}}, descriptors, observed()), /same model/)
})
