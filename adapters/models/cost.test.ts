import {test} from 'node:test'
import assert from 'node:assert/strict'
import {modelCost, finiteReserve, modelSessionReserve} from './cost.ts'
import {modelPricing} from './pricing.ts'
import {readModelCatalog} from '../../host/model-catalog.ts'
import {addUSD, atLeastUSD} from '../../utils/money.ts'

const catalog = readModelCatalog(new URL('./openrouter/models.yaml', import.meta.url)).entries
const descriptor = catalog.get('gpt-6-luna')!
const audio = {pricing: [{quantity: 'audio_seconds', unit: 'second', currency: 'USD', amount: '0.006'}]}
const reported = {prompt_tokens: 1000000, completion_tokens: 0}

test('only a session with a declared conservative budget reserves its full tariff across modalities', () => {
  const models = readModelCatalog(new URL('./gemini-live/models.yaml', import.meta.url)).entries
  const conversation = models.get('conversation')!, request = models.get('audio')!
  assert.equal(modelSessionReserve(conversation, modelPricing(conversation)), '0.417792')
  assert.equal(modelSessionReserve(request, modelPricing(request)), undefined)
})

test('classification exposure refuses unknown output bounds and unsupported tariffs', () => {
  const classification = catalog.get('jev')!
  const rates = modelPricing(classification).pricing!
  for (const pricing of [rates.filter(rate => rate.quantity !== 'output_tokens'),
    rates.map(rate => rate.quantity === 'output_tokens' ? {...rate, amount: '0.1'} : rate),
    [...rates, {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '1', min_prompt_tokens: 32000}],
    [...rates, {quantity: 'requests', unit: 'request', currency: 'USD', amount: '1'}]])
    assert.equal(finiteReserve(classification, modelPricing({pricing})), undefined)
  assert.equal(finiteReserve(classification, modelPricing({pricing: null, funding: 'account-quota'})), undefined)
})

test('embedding admission bounds the whole batch and settles only the reported tokens', () => {
  const embedding = catalog.get('text-embedding-3-small')!, tariff = modelPricing(embedding)
  assert.deepEqual(finiteReserve(embedding, tariff), {usd: '0.006', capacity: {input: 300000}})
  assert.equal(modelCost('embedding', tariff, {prompt_tokens: 2, total_tokens: 2}).usd, '0.00000004')
  const perTextOnly = {...embedding, max_input_tokens: undefined, context_length: 8192}
  assert.equal(finiteReserve(perTextOnly, tariff), undefined)
  const tier = {...tariff.pricing![0]!, amount: '0.04', min_prompt_tokens: 1000}
  assert.equal(finiteReserve(embedding, {pricing: [...tariff.pricing!, tier]})?.usd, '0.012')
  assert.equal(finiteReserve(embedding, {pricing: [tier]}), undefined)
})

test('catalog costs preserve decimal precision, cache buckets, prompt tiers and unknown evidence', () => {
  assert.equal(addUSD('0.00000000000001', '100.20'), '100.20000000000001')
  assert.equal(addUSD('0.0', '0'), '0')
  assert.ok(atLeastUSD('0.300', addUSD('0.1', '0.2')))
  assert.throws(() => addUSD('NaN', '0'))
  assert.throws(() => addUSD('-1', '0'))
  assert.equal(modelCost('generation', modelPricing(descriptor), {prompt_tokens: 100, completion_tokens: 0}).usd, '0.00001')
  assert.equal(modelCost('generation', modelPricing(descriptor), reported).usd, '0.2')
  const priced = modelPricing({pricing: [
    {quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '2'},
    {quantity: 'output_tokens', unit: 'million_tokens', currency: 'USD', amount: '5'},
    {quantity: 'input_cache_read', unit: 'million_tokens', currency: 'USD', amount: '0.2'},
    {quantity: 'input_cache_write', unit: 'million_tokens', currency: 'USD', amount: '2.5'},
  ]})
  const chat = modelCost('generation', priced, {prompt_tokens: 1000000, completion_tokens: 100000,
    prompt_tokens_details: {cached_tokens: 500000, cache_write_tokens: 100000}})
  const messages = modelCost('generation', priced, {input_tokens: 400000, output_tokens: 100000,
    cache_read_input_tokens: 500000, cache_creation_input_tokens: 100000})
  assert.equal(chat.usd, '1.65')
  assert.deepEqual(chat, messages)
  for (const usage of [null, {}, {prompt_tokens: 10}, {prompt_tokens: 1, completion_tokens: -1},
    {prompt_tokens: 1, completion_tokens: 0, prompt_tokens_details: {cached_tokens: 2}}])
    assert.equal(modelCost('generation', modelPricing(descriptor), usage).usd, null)
  assert.equal(modelCost('generation', modelPricing({pricing: null}), reported).usd, null)
  const media = [...catalog.values()].find(row => row.operation === 'video-generation')!
  assert.deepEqual(modelCost('video-generation', modelPricing(media), {cost: 0.0000001}), {usd: '0.0000001', basis: 'provider_reported', quantities: {reported_usd: 0.0000001}})
  assert.equal(modelCost('video-generation', modelPricing(media), {cost: -1}).usd, null)
  assert.equal(modelCost('video-generation', modelPricing(media), {}).usd, null)
})

test('finite audio pricing preserves fractional reported seconds and decimal USD without guessing missing evidence', () => {
  assert.deepEqual(modelCost('transcription', modelPricing(audio), {audioSeconds: 1.25}), {usd: '0.0075', basis: 'catalog_estimate', quantities: {audio_seconds: 1.25}})
  assert.equal(modelCost('transcription', modelPricing(audio), {audioSeconds: 0.02}).usd, '0.00012')
  assert.equal(modelCost('transcription', modelPricing(audio), {audioSeconds: 0.00625}).usd, '0.0000375')
  assert.equal(modelCost('transcription', modelPricing(audio), {audioSeconds: 1e-7}).usd, '0.0000000006')
  assert.equal(modelCost('transcription', modelPricing({pricing: [{...modelPricing(audio).pricing![0]!, amount: '0.00000000000001'}]}), {audioSeconds: 0.125}).usd, '0.00000000000000125')
  assert.equal(modelCost('transcription', modelPricing({pricing: [{...modelPricing(audio).pricing![0]!, amount: '0.1'}]}), {audioSeconds: 0.30000000000000004}).usd, '0.030000000000000004',
    'The reported duration is preserved; currency arithmetic neither rounds it nor introduces another floating-point product')
  assert.equal(modelCost('transcription', modelPricing(audio), {audioSeconds: 0}).usd, '0', 'An explicit zero counter and a supported tariff establish a zero estimate')
  assert.equal(modelCost('transcription', modelPricing({pricing: [{...modelPricing(audio).pricing![0]!, amount: '0'}]}), {audioSeconds: 1.25}).usd, '0')
  for (const usage of [null, {}, {samples: 320}, {audioSeconds: '0.02'}, {audioSeconds: -1}, {audioSeconds: NaN},
    {audioSeconds: Infinity}, {audioSeconds: Number.MAX_SAFE_INTEGER + 1}]) assert.equal(modelCost('transcription', modelPricing(audio), usage).usd, null)
  for (const pricing of [null, [], [{...modelPricing(audio).pricing![0]!, quantity: 'input_tokens'}], [{...modelPricing(audio).pricing![0]!, unit: 'minute'}],
    [{...modelPricing(audio).pricing![0]!, currency: 'EUR'}], [{...modelPricing(audio).pricing![0]!, min_prompt_tokens: 1}],
    [...modelPricing(audio).pricing!, {...modelPricing(audio).pricing![0]!, quantity: 'requests'}], [{...modelPricing(audio).pricing![0]!, amount: '1'.repeat(129)}]])
    assert.equal(modelCost('transcription', modelPricing({pricing}), {audioSeconds: 0}).usd, null, 'A zero counter cannot make an unsupported tariff known')
  assert.equal(modelCost('transcription', modelPricing(audio), {audioSeconds: 1e-300}).usd, null)
  assert.equal(modelCost('transcription', modelPricing({pricing: [{...modelPricing(audio).pricing![0]!, amount: '9'.repeat(128)}]}), {audioSeconds: 99.5}).usd, null)
  assert.equal(modelCost('generation', modelPricing(audio), {...reported, audioSeconds: 1.25}).usd, null,
    'An audio-second tariff does not silently replace token accounting for a text operation')
})
