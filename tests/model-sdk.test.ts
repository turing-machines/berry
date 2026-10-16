import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../composition/models.ts'
import type { GenerationInput, GenerationTurn } from '../machine/models/generation.ts'
import { Context } from '../machine/context/context.ts'
import type { Json } from '../machine/memory/value.ts'
import {outputText} from '../adapters/models/format.ts'

const source = [new OpenRouterComponent(), new AnthropicComponent()]
const input: GenerationInput = { instructions: 'Answer.', input: 'hello', tools: [], turns: [] }
const connections = [
  { provider: 'anthropic', id: 'claude-haiku-4-5-20251001' },
  { provider: 'openrouter', id: 'anthropic/claude-haiku-4.5' },
] as const

test('unsupported completed Tool media remains usable across async notifications and model handoff', () => {
  const notification = {id: 'original-call', outcome: {status: 'completed' as const,
    content: {parts: [{text: 'Original result https://example.invalid/original.mp4'},
      {mediaType: 'video/mp4', url: 'https://example.invalid/original.mp4'}]}}}
  for (const connection of ['openrouter-haiku', 'anthropic-haiku']) {
    const selected = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      throw new Error('Preparing retained evidence must not dispatch inference')
    }, [connection]).resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: false})
    const turn: GenerationTurn = {response: {status: 'completed', text: 'Previous response', calls: [], continuation: null, usage: {}, metadata: null},
      results: [{id: notification.id, outcome: notification.outcome}], replay: 'portable'}
    for (const extra of [{notifications: [notification]}, {turns: [{...turn, notifications: [notification]}]}, {turns: [turn]}]) {
      const prepared = selected.generation.prepare({...input, ...extra}, selected.settings)
      const body = JSON.stringify((prepared as {body: Json}).body)
      assert.match(body, /Media omitted from model context: video\/mp4/)
      assert.match(body, /Original result https:\/\/example.invalid\/original.mp4/)
      assert.match(body, /original-call/)
    }
  }
})

test('media inside a structured Tool result reaches the model as media, never as base64 text', () => {
  // The shape of a context reader result: the request it reads carries a screenshot.
  const raw = Buffer.alloc(30000, 7).toString('base64')
  const screenshot = {mediaType: 'image/png', raw, filename: 'selection.png'}
  const content = {messages: [{id: 'request', content: {parts: [{text: 'Rewrite the text here'}, screenshot]}}],
    evidence: {note: 'the same screenshot again', image: screenshot}, calls: [{id: 'earlier', name: 'develop'}]}
  const turn: GenerationTurn = {response: {status: 'tool_calls', text: '', calls: [{id: 'read', name: 'read', args: {}}], continuation: null, usage: {}, metadata: null},
    results: [{id: 'read', outcome: {status: 'completed', content}}], replay: 'portable'}
  for (const [connection, sees] of [['openrouter-haiku', true], ['anthropic-haiku', true], ['openrouter-deepseek-flash', false]] as const) {
    const selected = models(source, {openrouter: 'fixture', anthropic: 'fixture'}, async () => {
      throw new Error('Preparing a request must not dispatch inference')
    }, [connection]).resolve({select: {operation: 'generation'}}, {operation: 'generation', tools: false, structured_output: false})
    const body = (selected.generation.prepare({...input, turns: [turn]}, selected.settings) as {body: Json}).body
    const text = JSON.stringify(body)
    assert.equal(text.split(raw).length - 1, sees ? 1 : 0, `${connection}: the bytes cross once as media, or not at all`)
    assert.match(text, /\\"attached\\":1,\\"filename\\":\\"selection.png\\",\\"mediaType\\":\\"image\/png\\"/)
    assert.match(text, /Rewrite the text here/)
    assert.match(text, /\\"name\\":\\"develop\\"/)
    if (!sees) assert.match(text, /Media omitted from model context: image\/png \(selection.png\)/)
  }
})

test('structured completion accepts one complete JSON fence without guessing or weakening its schema', () => {
  const schema = {type: 'object' as const, properties: {done: {type: 'boolean' as const}}, required: ['done'], additionalProperties: false}
  for (const fence of ['```json\n', '```\n', '~~~json\r\n']) {
    const text = fence + '{"done":true}\n' + fence.slice(0,3)
    assert.equal(outputText(text, schema), '{"done":true}')
    assert.throws(() => outputText(text.replace('true', '"true"'), schema), /expected boolean/)
    assert.throws(() => outputText('Here is the result:\n' + text, schema), /valid JSON/)
    assert.throws(() => outputText(text + '\n' + text, schema), /valid JSON/)
    assert.throws(() => outputText(text + '\nextra', schema), /valid JSON/)
  }
  assert.throws(() => outputText('```json\n{"done":true,}\n```', schema), /valid JSON/)
  assert.throws(() => outputText('```javascript\n{"done":true}\n```', schema), /valid JSON/)
  assert.equal(outputText('```json\n{"result":[1,2]}\n```', {type:'array',items:{type:'number'}}), '[1,2]')
})

test('long OpenRouter inference survives the SDK default timeout and remains cancellable without retry', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const owner = new AbortController()
  const dispatched = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined, attempts = 0
  const selected = models(source, {openrouter: 'fixture-key'}, async (_url, init) => {
    attempts++
    signal = init!.signal!
    dispatched.resolve()
    return new Promise<Response>((_resolve, reject) => signal!.addEventListener('abort',
      () => reject(signal!.reason), {once: true}))
  }).resolve({provider: 'openrouter', id: 'deepseek/deepseek-v4-flash'},
    {operation: 'generation', tools: false, structured_output: false})
  const pending = selected.generation.execute(selected.generation.prepare(input, selected.settings),
    {id: 'long-review', signal: owner.signal}).then(value => ({value}), error => ({error}))
  try {
    await dispatched.promise
    t.mock.timers.tick(600001)
    assert.equal(signal!.aborted, false, 'A ten-minute transport default must not truncate the longer review allowance')
    owner.abort()
    assert.equal(signal!.aborted, true)
    assert.ok('error' in await pending)
    assert.equal(attempts, 1)
  } finally { owner.abort(); await pending }
})

test('OpenRouter derives final-answer guidance and transport validation from the same output schema', async () => {
  const output = {type: 'object' as const, properties: {done: {type: 'boolean' as const}}, required: ['done'], additionalProperties: false}
  let valid = true
  const selected = models(source, {openrouter: 'fixture-key'}, async (_url, init) => {
    const body = JSON.parse(init!.body as string)
    const rendered = body.messages[0].content.split('\n').at(-1)
    assert.deepEqual(JSON.parse(rendered), output)
    assert.equal(body.response_format, undefined, 'Final answer schema must not constrain intermediate tool use')
    assert.equal(body.plugins, undefined)
    assert.deepEqual(body.tools[0].function.parameters, {type:'object'})
    return Response.json({choices:[{finish_reason:'stop', message:{role:'assistant',
      content:valid ? '{"done":true}' : 'Everything is ready.'}}]})
  }).resolve({provider:'openrouter', id:'deepseek/deepseek-v4-flash'}, {operation:'generation', tools:true, structured_output:true})
  const prepared = selected.generation.prepare({...input, output, tools:[{name:'inspect', description:'Inspect evidence.', input:{type:'object'}}]}, selected.settings)
  const call = {id:'structured', signal:new AbortController().signal}
  const result = await selected.generation.execute(prepared, call)
  assert.equal(result.isError, false)
  assert.equal((result.content as {text:string}).text, '{"done":true}')
  valid = false
  const invalid = await selected.generation.execute(prepared, call)
  assert.equal(invalid.isError, false, 'The completed inference retains a correctable content error')
  assert.match((invalid.content as {error: string}).error, /^Model output does not satisfy the requested schema: Expected valid JSON/)
  assert.match((invalid.content as {error: string}).error, /Correction:.*do not substitute a success claim or repeat earlier tool actions/)
  assert.equal((invalid.content as {text: string}).text, 'Everything is ready.')
})

for (const selection of connections) {
  test(`${selection.provider} retains the exact fenced completion alongside the validated JSON value`, async () => {
    const anthropic = selection.provider === 'anthropic'
    const text = '```json\n{"done":true}\n```'
    const continuation = anthropic ? [{type:'text',text}] : {role:'assistant',content:text}
    let requests = 0
    const selected = models(source, {[selection.provider]:'fixture-key'}, async () => {
      requests++
      return Response.json(anthropic
        ? {id:'response',type:'message',role:'assistant',content:continuation,stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}
        : {choices:[{finish_reason:'stop',message:continuation}]})
    }).resolve(selection, {operation:'generation',tools:false,structured_output:true})
    const output = {type:'object' as const,properties:{done:{type:'boolean' as const}},required:['done'],additionalProperties:false}
    const result = await selected.generation.execute(selected.generation.prepare({...input,output},selected.settings),
      {id:'fenced-output',signal:new AbortController().signal})
    assert.equal(result.isError,false)
    assert.equal((result.content as {text:string}).text,'{"done":true}')
    assert.deepEqual((result.content as {continuation:Json}).continuation,continuation)
    assert.equal((result.content as {error?:string}).error,undefined)
    assert.equal(requests,1)
  })

  test(`${selection.provider} preserves arbitrary unschematized tool arguments through its object envelope`, async () => {
    const anthropic = selection.provider === 'anthropic'
    let argument: Json | undefined
    const selected = models(source, {[selection.provider]: 'fixture-key'}, async (_url, init) => {
      const body = JSON.parse(init!.body as string)
      const parameters = anthropic ? body.tools[0].input_schema : body.tools[0].function.parameters
      assert.equal(parameters.properties.input.type, 'string')
      assert.match(parameters.properties.input.description, /JSON-encoded/)
      assert.deepEqual(parameters.required, [])
      assert.equal(parameters.additionalProperties, false)
      const envelope = argument === undefined ? {} : {input: JSON.stringify(argument)}
      return Response.json(anthropic ? {id: 'response', type: 'message', role: 'assistant',
        content: [{type: 'tool_use', id: 'call', name: 'identity', input: envelope}], stop_reason: 'tool_use', usage: {input_tokens: 1, output_tokens: 1}}
        : {choices: [{finish_reason: 'tool_calls', message: {role: 'assistant', content: null,
          tool_calls: [{id: 'call', type: 'function', function: {name: 'identity', arguments: JSON.stringify(envelope)}}]}}]})
    }).resolve(selection, {operation: 'generation', tools: true, structured_output: false})
    const prepared = selected.generation.prepare({...input, tools: [{name: 'identity', description: 'Return its argument'}]}, selected.settings)
    for (argument of [undefined, null, '', 42, false, [], {nested: [1, true, null]}]) {
      const result = await selected.generation.execute(prepared, {id: 'argument', signal: new AbortController().signal})
      assert.equal(result.isError, false)
      assert.deepEqual((result.content as {calls: Json[]}).calls, [{id: 'call', name: 'identity', ...(argument === undefined ? {} : {args: argument})}])
    }
  })

  test(`${selection.provider} validates object results directly and rejects wrappers and wrong field types`, async () => {
    const anthropic = selection.provider === 'anthropic'
    const output = {type:'object' as const, properties:{done:{type:'boolean' as const}}, required:['done'], additionalProperties:false}
    let value: Json = {done:true}
    const selected = models(source, {[selection.provider]:'fixture-key'}, async (_url, init) => {
      const body = JSON.parse(init!.body as string)
      assert.deepEqual(anthropic ? body.output_config.format.schema : body.response_format.json_schema.schema, output)
      const text = JSON.stringify(value)
      return Response.json(anthropic ? {id:'response', type:'message', role:'assistant', content:[{type:'text',text}], stop_reason:'end_turn', usage:{input_tokens:1,output_tokens:1}}
        : {choices:[{finish_reason:'stop',message:{role:'assistant',content:text}}]})
    }).resolve(selection, {operation:'generation',tools:false,structured_output:true})
    const prepared = selected.generation.prepare({...input,output}, selected.settings)
    const call = {id:'object-output',signal:new AbortController().signal}
    const accepted = await selected.generation.execute(prepared, call)
    assert.equal(accepted.isError, false)
    assert.equal((accepted.content as {text:string}).text, '{"done":true}')
    value = {done:'true'}
    const wrongType = await selected.generation.execute(prepared, call)
    assert.equal(wrongType.isError, false)
    assert.match((wrongType.content as {error: string}).error, /\$\.done: expected boolean; received string/)
    value = {result:{done:true}}
    const wrongShape = await selected.generation.execute(prepared, call)
    assert.equal(wrongShape.isError, false)
    assert.match((wrongShape.content as {error: string}).error, /\$: missing done \(expected boolean\).*Supply this required field/)
  })

  test(`${selection.provider} sends real conversation input without a fabricated initial message`, () => {
    const selected = models(source, { [selection.provider]: 'fixture-key' }, fetch)
      .resolve(selection, { operation: 'generation', tools: false, structured_output: false })
    const prepare = (value: GenerationInput) => (selected.generation.prepare(value, selected.settings) as { body: { messages: any[]; system?: string } }).body
    const messages = [{ id: 'first', content: 'What can you do?' }]
    const initial = prepare({ instructions: 'Answer.', tools: [], turns: [], messages })
    assert.deepEqual(initial.messages.filter(message => message.role === 'user'), [{ role: 'user', content: 'What can you do?' }])
    const continuation: Json = selection.provider === 'anthropic'
      ? [{ type: 'text', text: 'I can help.' }] : { role: 'assistant', content: 'I can help.' }
    const replay = prepare({ instructions: 'Answer.', tools: [], turns: [{ messages, results: [],
      response: { status: 'completed', text: 'I can help.', calls: [], continuation, usage: null, metadata: null } }],
      messages: [{ id: 'next', content: 'Help me now.' }] })
    assert.deepEqual(replay.messages.filter(message => message.role === 'user').map(message => message.content),
      ['What can you do?', 'Help me now.'])
    const empty = prepare({ ...input, input: '' })
    assert.equal(empty.messages.at(-1).content, '""', 'An explicit empty argument remains data, not invented instructions')
    const finite = prepare({ instructions: 'Say hello.', tools: [], turns: [] })
    assert.deepEqual(finite.messages, [{ role: selection.provider === 'anthropic' ? 'user' : 'system', content: 'Say hello.' }])
  })

  test(`${selection.provider} compiles selected context, preserves tool pairs, and checks changed-prefix reasoning`, async () => {
    const anthropic = selection.provider === 'anthropic'
    const continuation: Json = anthropic
      ? [{ type: 'tool_use', id: 'kept', name: 'lookup', input: {} }]
      : { role: 'assistant', content: null, tool_calls: [{ id: 'kept', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }
    const turn: GenerationTurn = { response: { status: 'tool_calls', text: '', calls: [{ id: 'kept', name: 'lookup' }],
      continuation, usage: null, metadata: null }, results: [{ id: 'kept', outcome: { status: 'completed', content: 'retained evidence' } }] }
    const context = (await (await new Context().append({ id: 'old', ...turn })).append({ id: 'recent', ...turn }))
      .select({ start: 1, summary: 'Earlier evidence was checked.' })
    let requests = 0
    const selected = models(source, { [selection.provider]: 'fixture-key' }, async (url, init) => {
      requests++
      const body = await new Request(url, init).json()
      const summaryIndex = anthropic ? 1 : 2
      assert.deepEqual(body.messages[summaryIndex], { role: 'user',
        content: 'Context summary (derived from earlier completed exchanges):\nEarlier evidence was checked.' })
      assert.equal(body.messages.length, summaryIndex + 3)
      assert.deepEqual(anthropic ? body.messages.at(-2).content : body.messages.at(-2), continuation)
      assert.deepEqual(body.messages.at(-1), anthropic
        ? { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'kept', is_error: false, content: 'retained evidence' }] }
        : { role: 'tool', tool_call_id: 'kept', content: 'retained evidence' })
      return Response.json(anthropic ? { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }
        : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] })
    }).resolve(selection, { operation: 'generation', tools: false, structured_output: false })
    const compiled = context.compile({ instructions: input.instructions, input: input.input!, tools: [] })
    const prepared = selected.generation.prepare(compiled, selected.settings, true)
    assert.equal((await selected.generation.execute(prepared, { id: 'context', signal: new AbortController().signal })).isError, false)
    assert.equal(requests, 1)
    const opaque: Json = anthropic
      ? [{ type: 'thinking', thinking: 'reasoning', signature: 'signed' }, ...continuation as readonly Json[]]
      : { ...continuation as Record<string, Json>, reasoning_details: [{ type: 'reasoning.encrypted', data: 'signed' }] }
    const withThinking: GenerationInput = { ...compiled, turns: [{ ...turn, response: { ...turn.response, continuation: opaque } }] }
    assert.throws(() => selected.generation.prepare(withThinking, selected.settings, true), /changed prefix/)
    if (!anthropic) {
      for (const detail of [{ type: 'reasoning.text', text: 'signed', signature: 'opaque' }, { type: 'future.reasoning', text: 'unknown' }]) {
        const unsafe = { ...withThinking, turns: [{ ...turn, response: { ...turn.response,
          continuation: { ...continuation as Record<string, Json>, reasoning_details: [detail] as Json } } }] }
        assert.throws(() => selected.generation.prepare(unsafe, selected.settings, true), /changed prefix/)
      }
    }
    // A later response generated under the already-selected prefix is valid.
    assert.doesNotThrow(() => selected.generation.prepare(withThinking, selected.settings, false))
  })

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
      assert.deepEqual(response, { isError: true, content: { error: { type: 'api_error',
        message: `${selection.provider === 'anthropic' ? 'Anthropic' : 'OpenRouter'} request failed with HTTP ${status}`,
        status, retryable: true, retry_after_ms: null } }, retry: {kind: status === 429 ? 'rate_limit' : 'transient'} })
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
