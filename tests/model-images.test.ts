import {test} from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {randomBytes} from 'node:crypto'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {models} from '../composition/models.ts'
import {fitWireImages, wireImage} from '../adapters/models/images.ts'
import type {Json} from '../machine/memory/value.ts'

// Noise does not compress: a 1600x1200 PNG of it is several MiB.
const noise = (width: number, height: number) => sharp(randomBytes(width * height * 3), {raw: {width, height, channels: 3}}).png().toBuffer()
const size = async (base64: string) => {const {width, height, format} = await sharp(Buffer.from(base64, 'base64')).metadata(); return {width, height, format}}

test('an image beyond the wire bound is sent as a JPEG within it; one within it is sent exactly', async () => {
  const large = (await noise(3000, 1500)).toString('base64'), small = (await noise(64, 64)).toString('base64')
  assert.ok(Buffer.from(large, 'base64').length > wireImage.bytes)
  const chat = {messages: [{role: 'user', content: [{type: 'text', text: 'Look'}, {type: 'image_url', image_url: {url: `data:image/png;base64,${large}`, detail: 'high'}},
    {type: 'image_url', image_url: {url: `data:image/png;base64,${small}`}}, {type: 'image_url', image_url: {url: 'https://example.invalid/picture.png'}}]}]}
  const sent = await fitWireImages(chat as Json) as typeof chat
  const [, fitted, kept, remote] = sent.messages[0]!.content as any[]
  const [, mediaType, data] = /^data:([^;]+);base64,(.*)$/s.exec(fitted.image_url.url)!
  assert.equal(mediaType, 'image/jpeg')
  assert.ok(Buffer.from(data!, 'base64').length <= wireImage.bytes)
  const shown = await size(data!)
  assert.ok(shown.format === 'jpeg' && shown.width! <= wireImage.edge && shown.width === shown.height! * 2, JSON.stringify(shown))
  assert.equal(fitted.image_url.detail, 'high')
  assert.equal(kept, chat.messages[0]!.content[2], 'An image within the bound keeps its exact bytes')
  assert.equal(remote, chat.messages[0]!.content[3], 'A URL is the provider\'s to fetch, never fetched here')
  assert.deepEqual(await fitWireImages(chat as Json), sent, 'The same image always yields the same bytes')
  const unchanged = {messages: [{role: 'user', content: [{type: 'image_url', image_url: {url: `data:image/png;base64,${small}`}}]}]}
  assert.equal(await fitWireImages(unchanged as Json), unchanged, 'A body with nothing to fit is sent as it is')
  const messages = {messages: [{role: 'user', content: [{type: 'image', source: {type: 'base64', media_type: 'image/png', data: large}},
    {type: 'image', source: {type: 'base64', media_type: 'image/png', data: 'not-an-image'}}]}]}
  const anthropic = await fitWireImages(messages as Json) as typeof messages
  const [image, opaque] = anthropic.messages[0]!.content as any[]
  assert.equal(image.source.media_type, 'image/jpeg')
  assert.equal(image.source.data, data, 'Both protocols send the same fitted bytes')
  assert.equal(opaque, messages.messages[0]!.content[1], 'Bytes this owner cannot decode are the provider\'s to judge')
})

test('OpenRouter sends the fitted image while the prepared request keeps the original', async () => {
  const large = (await noise(2400, 1800)).toString('base64')
  let sent: any
  const selected = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture-key'}, async (_url, init) => {
    sent = JSON.parse(init!.body as string)
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Seen.'}}]})
  }, ['openrouter-haiku']).resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: false})
  const prepared = selected.generation.prepare({instructions: 'Describe.', input: {parts: [{text: 'This photo'}, {mediaType: 'image/png', raw: large}]}, tools: [], turns: []}, selected.settings)
  const result = await selected.generation.execute(prepared, {id: 'fit', signal: new AbortController().signal})
  assert.equal(result.isError, false)
  assert.ok(JSON.stringify(prepared).includes(large), 'History keeps the original image')
  const url = sent.messages.flatMap((message: any) => Array.isArray(message.content) ? message.content : []).find((part: any) => part.type === 'image_url').image_url.url
  assert.match(url, /^data:image\/jpeg;base64,/)
  assert.ok(!JSON.stringify(sent).includes(large))
  assert.ok((await size(url.split(',')[1])).width! <= wireImage.edge)
})
