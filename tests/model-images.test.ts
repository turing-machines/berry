import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import sharp from 'sharp'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {CloudGeneration} from '../components/openrouter/cloud-generation.ts'
import {plainDialect} from '../adapters/models/dialect.ts'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {fitImages, modelImage} from '../adapters/models/images.ts'
import {descriptor, enrollmentId, profile} from './fixtures/cloud-model.ts'
import {limits, setup} from './helpers.ts'
import type {GenerationInput} from '../machine/models/generation.ts'

// Random pixels do not compress: such a PNG is several MiB.
const noise = (width: number, height: number) => sharp(randomBytes(width * height * 3), {raw: {width, height, channels: 3}}).png().toBuffer()
const size = async (raw: string) => {const {width, height, format} = await sharp(Buffer.from(raw, 'base64')).metadata(); return {width: width!, height: height!, format}}

test('every image beyond the model bound is given as a JPEG within it, wherever it is nested; others stay exact', async () => {
  const large = (await noise(3000, 1500)).toString('base64'), small = (await noise(64, 64)).toString('base64')
  assert.ok(Buffer.from(large, 'base64').length > modelImage.bytes)
  const input: GenerationInput = {instructions: 'Look.', input: {parts: [{text: 'This photo'}, {mediaType: 'image/png', raw: large, filename: 'photo.png'}]}, tools: [],
    turns: [{response: {status: 'tool_calls', text: '', calls: [{id: 'read', name: 'read', args: {}}], continuation: null, usage: {}, metadata: null},
      results: [{id: 'read', outcome: {status: 'completed', content: {messages: [{content: {parts: [{mediaType: 'image/png', raw: large}, {mediaType: 'image/png', raw: small},
        {mediaType: 'application/pdf', raw: large}, {mediaType: 'image/png', raw: 'bm90IGFuIGltYWdl'}]}}]}}}], replay: 'portable'}]}
  const fitted = await fitImages(input)
  const photo = (fitted.input as any).parts[1], nested = (fitted.turns[0]!.results[0]!.outcome.content as any).messages[0].content.parts
  assert.equal(photo.mediaType, 'image/jpeg')
  assert.equal(photo.filename, 'photo.png', 'The part keeps its name')
  assert.ok(Buffer.from(photo.raw, 'base64').length <= modelImage.bytes)
  const shown = await size(photo.raw)
  assert.ok(shown.format === 'jpeg' && shown.width <= modelImage.edge && shown.width === shown.height * 2, JSON.stringify(shown))
  assert.equal(nested[0].raw, photo.raw, 'A nested image is fitted to the same bytes')
  const original = (input.turns[0]!.results[0]!.outcome.content as any).messages[0].content.parts
  assert.equal(nested[1], original[1], 'An image within the bound is given exactly')
  assert.equal(nested[2], original[2], 'Other media is the connection\'s to judge')
  assert.equal(nested[3], original[3], 'Bytes that are not an image stay as they are')
  assert.deepEqual(await fitImages(input), fitted, 'The same image always yields the same bytes')
  assert.equal((input.input as any).parts[1].raw, large, 'The input is not changed in place')
  const unchanged: GenerationInput = {instructions: 'Look.', input: {parts: [{mediaType: 'image/png', raw: small}]}, tools: [], turns: []}
  assert.equal(await fitImages(unchanged), unchanged, 'An input with nothing to fit is the same value')
})

test('a routine sends the fitted image while History keeps the original', async () => {
  const large = (await noise(2400, 1800)).toString('base64'), input = {parts: [{text: 'Describe this photo.'}, {mediaType: 'image/png', raw: large}]}
  const requests: any[] = []
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    requests.push(JSON.parse(String(init!.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'A photo.'}}]})
  }, ['openrouter-gemini'])
  const routine = composeRoutines([parseRoutine('---\nname: main\ndescription: Describe a photo\ninput: {type: object}\nmodel:\n  select: {operation: generation, input_modalities: [image]}\n---\nDescribe the supplied photo.\n')],
    catalog, [], ['openrouter-gemini']).routines[0]!
  const {control} = await setup([...catalog.bindings, routine.binding])
  try {
    const id = await control.start('main', input, routine.permissions, limits)
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'A photo.'})
    const url = requests[0].messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).find((part: any) => part.type === 'image_url').image_url.url
    assert.match(url, /^data:image\/jpeg;base64,/)
    assert.ok((await size(url.split(',')[1])).width <= modelImage.edge)
    assert.ok(!JSON.stringify(requests[0]).includes(large))
    assert.deepEqual(await control.value(control.view(id).input!), input, 'History keeps the original image')
  } finally {await control.close()}
})

test('Cloud admits a photo its complete-input bound refused before', async () => {
  const model = new CloudGeneration({...descriptor, input_modalities: ['text', 'image']}, profile,
    new GatewayClient('https://cloud.example', enrollmentId, async () => 'x'.repeat(43), async () => {throw new Error('No IO while preparing')}), {identity: 'images'}, plainDialect)
  const input: GenerationInput = {instructions: 'Describe.', input: {parts: [{text: 'This photo'}, {mediaType: 'image/png', raw: (await noise(1600, 1200)).toString('base64')}]}, tools: [], turns: []}
  assert.throws(() => model.prepare(input, {max_output_tokens: 100}), /768 KiB of complete input/)
  const prepared = model.prepare(await model.admit(input), {max_output_tokens: 100}) as {input: string}
  assert.match(prepared.input, /data:image\/jpeg;base64,/)
})
