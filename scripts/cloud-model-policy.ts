import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {modelDefaults, type ModelRoles} from '../composition/model-defaults.ts'
import {describeModels} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import type {ModelDescriptor} from '../machine/models/descriptor.ts'
import {address} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'

// Release projection, never a second authored model selection or runtime import
// into the machine. Supplier identities and native ceilings come from the
// selected provider's observed catalog; customer funding is a separate concern.
type Endpoint = {model_id: string; name: string; provider_name: string; tag: string; context_length: number;
  max_completion_tokens: number; max_prompt_tokens: number | null;
  pricing: {prompt: string; completion: string; overrides?: {prompt: string; completion: string}[]}}
// The public Cloud model contract (readModelProfile) bounds every profile's
// outputs to 128 Ki tokens.
const outputTokens = 131072

const nano = (dollars: string) => {
  assert.match(dollars, /^\d+(?:\.\d{1,9})?$/)
  const [whole, fraction = ''] = dollars.split('.')
  return BigInt(whole!) * 1000000000n + BigInt(fraction.padEnd(9, '0'))
}
export function projectCloudModels(roles: ModelRoles, descriptors: readonly ModelDescriptor[], endpoints: Readonly<Record<string, readonly Endpoint[]>>) {
  const pick = (connection: string) => {
    const model = descriptors.find(item => item.connection === connection)
    assert.ok(model && model.provider === 'openrouter', 'The configured Cloud release requires an available OpenRouter connection')
    return model
  }
  const request = pick(roles.generation.request), stream = pick(roles.generation.stream), classification = pick(roles.classification)
  assert.equal(request.operation, 'generation'); assert.equal(request.interaction, 'request')
  assert.equal(stream.operation, 'generation'); assert.equal(stream.interaction, 'stream')
  assert.equal(classification.operation, 'classification'); assert.equal(classification.interaction, 'request')
  assert.equal(request.id, stream.id, 'The finite Cloud profile requires the same model for request and stream')
  const route = (model: ModelDescriptor) => {
    const provider = (model.defaults.extra_body as {provider?: {only?: string[]; allow_fallbacks?: boolean}} | undefined)?.provider
    assert.ok(provider && provider.only?.length === 1 && provider.allow_fallbacks === false, 'Cloud generation requires one explicit supplier route without fallback')
    return provider.only[0]!
  }
  assert.equal(route(request), route(stream)); assert.equal(request.defaults.effort, stream.defaults.effort)
  assert.equal(request.defaults.max_output_tokens, stream.defaults.max_output_tokens)
  const generation = endpoints[request.id]?.find(item => item.tag === route(request))
  const decisions = endpoints[classification.id]
  assert.ok(generation && decisions?.length === 1, 'The selected supplier must have one unambiguous observed endpoint')
  const decision = decisions[0]!
  assert.equal(generation.model_id, request.id); assert.equal(decision.model_id, classification.id)
  assert.equal(generation.context_length, request.context_length); assert.equal(stream.context_length, request.context_length)
  assert.ok(Number.isSafeInteger(request.defaults.max_output_tokens) && Number(request.defaults.max_output_tokens) > 0
    && Number(request.defaults.max_output_tokens) <= generation.max_completion_tokens)
  const properties = request.settings.properties, streamProperties = stream.settings.properties
  assert.ok(isObject(properties) && isObject(properties.max_output_tokens) && isObject(streamProperties))
  const maximum = properties.max_output_tokens.maximum
  assert.ok(typeof maximum === 'number' && Number.isSafeInteger(maximum) && maximum > 0 && maximum <= generation.max_completion_tokens)
  assert.deepEqual(streamProperties.max_output_tokens, properties.max_output_tokens)
  const effort = properties.effort
  assert.deepEqual(streamProperties.effort, effort)
  const reasoningEfforts = effort === undefined ? undefined : isObject(effort) ? effort.enum : undefined
  assert.ok(effort === undefined || Array.isArray(reasoningEfforts) && reasoningEfforts.length > 0 && reasoningEfforts.length <= 4
    && reasoningEfforts.every(value => typeof value === 'string' && ['low', 'medium', 'high', 'xhigh'].includes(value)))
  assert.equal(decision.context_length, classification.max_input_tokens)
  assert.equal(decision.max_prompt_tokens, classification.context_length)
  const prices = (model: ModelDescriptor, endpoint: Endpoint) => {
    const maximum = (field: 'prompt' | 'completion') => [endpoint.pricing, ...endpoint.pricing.overrides ?? []]
      .map(tier => nano(tier[field])).reduce((a, b) => a > b ? a : b)
    const catalog = (quantity: string) => {
      const rates = model.pricing?.filter(rate => rate.quantity === quantity)
      assert.ok(rates?.length && rates.every(rate => rate.currency === 'USD' && rate.unit === 'million_tokens'))
      return rates.map(rate => nano(rate.amount) / 1000000n).reduce((a, b) => a > b ? a : b)
    }
    assert.equal(catalog('input_tokens'), maximum('prompt'), 'Review changed supplier input tariffs before release')
    assert.equal(catalog('output_tokens'), maximum('completion'), 'Review changed supplier output tariffs before release')
    return {inputNanoPerToken: maximum('prompt').toString(), outputNanoPerToken: maximum('completion').toString(), requestNano: '0'}
  }
  const responseModel = (endpoint: Endpoint) => {
    const identity = endpoint.name.slice(endpoint.provider_name.length + 3)
    assert.equal(endpoint.name, endpoint.provider_name + ' | ' + identity)
    assert.ok(identity === endpoint.model_id || identity.startsWith(endpoint.model_id + '-') && /^\d{8}$/.test(identity.slice(endpoint.model_id.length + 1)), 'Review the concrete supplier model identity')
    return identity
  }
  return {source: {roles, descriptors: [request, stream, classification].map(model => address(model))},
    generation: {model: request.id, responseModel: responseModel(generation), provider: generation.tag, responseProvider: generation.provider_name,
      // A model's default response size is not its supported response ceiling.
      contextTokens: generation.context_length, outputTokens: Math.min(maximum, outputTokens), ...prices(request, generation),
      ...(reasoningEfforts === undefined ? {} : {reasoningEfforts}),
      ...(request.defaults.effort === undefined ? {} : {reasoningEffort: request.defaults.effort})},
    classification: {model: classification.id, responseModel: responseModel(decision), provider: decision.provider_name,
      inputTokens: decision.context_length, questionTokens: decision.max_prompt_tokens!, outputTokens: Math.min(decision.max_completion_tokens, outputTokens),
      ...prices(classification, decision)}}
}

if (import.meta.main) {
  const [mode, output] = process.argv.slice(2)
  if (!['--output', '--check'].includes(mode!) || !output || process.argv.length !== 4) throw new Error('Usage: node scripts/cloud-model-policy.ts --output|--check <cloud>/deploy/model-policy.json')
  const descriptors = describeModels([new OpenRouterComponent()]).models
  const ids = [...new Set(Object.values(modelDefaults.generation).concat(modelDefaults.classification).map(connection => {
    const model = descriptors.find(item => item.connection === connection)
    assert.ok(model, 'Configured model connection is missing'); return model.id
  }))]
  const endpoints: Record<string, Endpoint[]> = {}
  for (const id of ids) {
    const response = await fetch('https://openrouter.ai/api/v1/models/' + id + '/endpoints', {signal: AbortSignal.timeout(20000), redirect: 'error'})
    assert.equal(response.status, 200)
    const chunks: Uint8Array[] = []; let size = 0
    for await (const chunk of response.body!) {size += chunk.length; assert.ok(size <= 262144); chunks.push(chunk)}
    endpoints[id] = JSON.parse(Buffer.concat(chunks).toString()).data.endpoints
  }
  const policy = projectCloudModels(modelDefaults, descriptors, endpoints), source = JSON.stringify(policy, null, 2) + '\n'
  if (mode === '--check') assert.equal(await readFile(output, 'utf8'), source, 'Cloud projection differs from the central model roles or verified supplier facts')
  else await writeFile(output, source)
  console.log(JSON.stringify({output, checked: mode === '--check', generation: policy.generation.model, classification: policy.classification.model}))
}
