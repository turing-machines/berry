import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { models } from '../composition/models.ts'
import type { GenerationInput } from '../machine/models/generation.ts'

const source = readFileSync(new URL('../assemblies/models.yaml', import.meta.url), 'utf8')
const input: GenerationInput = { instructions: 'Answer.', input: 'hello', tools: [], turns: [] }
const connections = [
  { provider: 'anthropic', id: 'claude-haiku-4-5-20251001' },
  { provider: 'openrouter', id: 'anthropic/claude-haiku-4.5' },
] as const

for (const selection of connections) {
  test(`${selection.provider} SDK makes one attempt on HTTP failure and propagates cancellation`, { timeout: 5000 }, async () => {
    let attempts = 0
    const keys = { [selection.provider]: 'fixture-key' }
    const needs = { operation: 'generation' as const, tools: false, structured_output: false }
    for (const status of [429, 500]) {
      const selected = models(source, keys, async () => {
        attempts++
        return Response.json({ error: { message: 'fixture-key' } }, { status })
      }).resolve(selection, needs)
      const response = await selected.generation.execute(selected.generation.prepare(input, selected.settings),
        { id: 'http-failure', signal: new AbortController().signal })
      assert.deepEqual(response, { isError: true, content: `${selection.provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'} request failed with HTTP ${status}` })
    }
    assert.equal(attempts, 2)

    const started = Promise.withResolvers<void>()
    const abort = new AbortController()
    let cancelled = false
    const selected = models(source, keys, async (url, init) => {
      attempts++
      const request = new Request(url, init)
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => { cancelled = true; reject(new Error('cancelled')) }, { once: true })
        started.resolve()
      })
    }).resolve(selection, needs)
    const rejected = assert.rejects(selected.generation.execute(selected.generation.prepare(input, selected.settings),
      { id: 'cancelled', signal: abort.signal }))
    await started.promise
    abort.abort()
    await rejected
    assert.equal(cancelled, true)
    assert.equal(attempts, 3)
  })
}

test('OpenAI SDK transport retains OpenRouter image parts and provider extensions', async () => {
  const content = [{ type: 'text', text: 'Describe this.' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture', detail: 'high' } }]
  const selected = models(source, { openrouter: 'fixture-key' }, async (url, init) => {
    const body = await new Request(url, init).json()
    assert.deepEqual(body.messages[1].content, content)
    assert.deepEqual(body.provider, { require_parameters: true, allow_fallbacks: false })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'received' } }] })
  }).resolve(connections[1]!, { operation: 'generation' as const, tools: false, structured_output: false })
  // This isolates wire transport; native media input construction remains a later slice.
  const prepared = selected.generation.prepare(input, selected.settings) as { body: { messages: unknown[] } }
  const request = { ...prepared, body: { ...prepared.body, messages: [
    { role: 'system', content: 'Answer.' }, { role: 'user', content },
  ] } }
  assert.equal((await selected.generation.execute(request, { id: 'image-wire', signal: new AbortController().signal })).isError, false)
})
