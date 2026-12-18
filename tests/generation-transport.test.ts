import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {test} from 'node:test'
import {WebSocketServer} from 'ws'
import {SystemClock} from '../adapters/clock/system.ts'
import {AnthropicGeneration} from '../adapters/models/anthropic/generation.ts'
import {openai} from '../adapters/models/openai/provider.ts'
import {OpenAIGeneration} from '../adapters/models/openai/generation.ts'
import {OpenRouterGeneration} from '../adapters/models/openrouter/generation.ts'
import {WebSocketDuplex} from '../adapters/websocket/duplex.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {createGenerationExecutor} from '../runtime/routines/generation.ts'
import {assembleControl} from '../runtime/runtime.ts'

const access = {identity: 'fixture', key: async () => 'selected'}
const image = Buffer.alloc(512, 42).toString('base64')
const sse = (data: unknown) => new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n',
  {headers: {'content-type': 'text/event-stream'}})

test('a batch larger than the model request stays addressable and a selected file takes priority without repeating work', async t => {
  const requests: string[] = []
  const limit = 8192
  const initial = Buffer.alloc(3150, 40)
  const pictures = [1, 2, 3].map(n => Buffer.alloc(3400, n))
  let writes = 0, chosen = -1, omitted: number[] = []
  const model = new OpenAIGeneration({model: 'test', responseModel: 'test', settings: {type: 'object'},
    inputModalities: ['text', 'image'], maxOutputTokens: 128, requestBytes: limit, responseBytes: limit},
  access, async (_, init) => {
    const wire = String(init?.body)
    const n = requests.push(wire)
    const tool = (name: string, args: object) => ({type: 'function_call', name, call_id: 'id-' + n, arguments: JSON.stringify(args)})
    let output
    if (n === 1) output = tool('produce', {})
    else if (n === 2) {
      const messages = JSON.parse(wire).input
      const receipt = messages.find((m: {type: string}) => m.type === 'function_call_output')
      const {parts} = JSON.parse(receipt.output).value
      // Names collide. Each missing image needs an unambiguous file operand.
      const notices = messages.flatMap((m: {role: string; content: unknown[]}) => m.role === 'user' ? m.content : [])
        .flatMap((part: {text?: string}) => part.text?.includes('"presented":false') && part.text.includes('"reason"') ? [JSON.parse(part.text)] : [])
      omitted = notices.map(({file}: {file?: {$ref: string}}) => parts.findIndex((part: {file: {$ref: string}}) => part.file.$ref === file?.$ref))
      chosen = omitted.at(-1)!
      output = tool('context_read', {file: notices.at(-1).file})
    } else if (n === 3) {
      const messages = JSON.parse(wire).input
      const original = JSON.parse(messages[1].content.find((part: {text?: string}) => part.text?.includes('start.png')).text)
      output = tool('context_read', {file: original.file})
    } else output = {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'done'}]}
    return sse({type: 'response.completed', response: {status: 'completed', output: [output]}})
  })
  const runtime = assembleControl({id: 'retained', identify: randomUUID, clock: new SystemClock(),
    limits: {receipts: 16, sessions: 1, calls: 12, dispatches: 2, cleanupMs: 1000, valueBytes: 65536, io: {messages: 4, bytes: 4096}},
    bindings: [model.binding('model'), {id: 'work', body: {tools: ['produce', 'context_read']},
      imports: {produce: 'produce', context_read: 'context_read', __model__: 'model'},
      executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
    {id: 'produce', body: null, input: {type: 'object'}, imports: {retain: 'content_retain'}, executor: {async execute(ctx) {
      writes++
      const parts = []
      for (const picture of pictures) parts.push(await ctx.content.retain((async function* () {yield picture})(),
        {filename: 'sample.png', mediaType: 'image/png'}, ctx.signal))
      return {status: 'completed', value: {parts}}
    }}}]})
  t.after(() => runtime.close())
  const run = await runtime.start('work', {parts: [{file: null}]}, {
    permissions: ['work', 'model', 'produce', 'context_read', 'content_retain'], deadline: Date.now() + 10000,
  }, [{at: '/parts/0/file', mediaType: 'image/png', filename: 'start.png', source: (async function* () {yield initial})()}], t.signal)
  assert.deepEqual((await run.attachment!.done).thread.call.outcome, {status: 'completed', value: 'done'})
  assert.equal(writes, 1)
  assert.equal(requests.length, 4)
  assert.ok(requests.every(wire => Buffer.byteLength(wire) <= limit && !wire.includes('alreadyVisible')))
  const images = requests.map(body => JSON.parse(body).input.flatMap((message: {content: {image_url?: string}[]}) =>
    Array.isArray(message.content) ? message.content.flatMap(part => part.image_url ?? []) : []))
  const url = (picture: Buffer) => 'data:image/png;base64,' + picture.toString('base64')
  assert.deepEqual(images[0], [url(initial)])
  assert.equal(images[1].length, 1)
  assert.ok(!images[1].includes(url(initial)))
  assert.deepEqual(omitted, pictures.flatMap((picture, i) => images[1].includes(url(picture)) ? [] : [i]))
  assert.deepEqual(images.slice(2), [[url(pictures[chosen]!)], [url(initial)]])
})

// A provider can lose a transport reference after a tool already committed.
async function record(model: BindingDefinition, pictures: Buffer[] = []) {
  let effects = 0
  const runtime = assembleControl({id: 'media', identify: randomUUID, clock: new SystemClock(),
    limits: {receipts: 16, sessions: 1, calls: 8, dispatches: 2, cleanupMs: 1000, valueBytes: 65536, io: {messages: 4, bytes: 4096}},
    bindings: [model, {id: 'work', body: {tools: ['record']}, imports: {record: 'record', __model__: model.id},
      executor: createGenerationExecutor({instructions: 'Inspect', interactive: false, stream: false})},
    {id: 'record', body: null, input: {type: 'object'}, imports: {retain: 'content_retain'}, executor: {async execute(ctx) {
      const picture = pictures[effects++]
      if (picture) {
        const part = await ctx.content.retain((async function* () {yield picture})(),
          {filename: effects + '.png', mediaType: 'image/png'}, ctx.signal)
        return {status: 'completed', value: {parts: [part]}}
      }
      return {status: 'completed', value: 'write receipt'}
    }}}]})
  try {
    const run = await runtime.start('work', {parts: [{mediaType: 'image/png', raw: image}]},
      {permissions: ['work', 'record', 'content_retain', model.id], deadline: Date.now() + 10000})
    assert.deepEqual((await run.attachment!.done).thread.call.outcome, {status: 'completed', value: 'done'})
    assert.equal(effects, pictures.length || 1)
  } finally {await runtime.close()}
}

test('Anthropic receives the retained bytes inside the corresponding tool result', async () => {
  const picture = Buffer.alloc(2048, 45)
  const requests: string[] = []
  const model = new AnthropicGeneration({model: 'test', responseModel: 'test', settings: {type: 'object'},
    inputModalities: ['text', 'image'], maxOutputTokens: 128, requestBytes: 8192, responseBytes: 8192},
  access, async (_, init) => {
    const first = requests.push(String(init?.body)) === 1
    const events = [
      {type: 'message_start', message: {type: 'message', id: 'msg', role: 'assistant', model: 'test', content: [], stop_reason: null, usage: {}}},
      {type: 'content_block_start', index: 0, content_block: first ? {type: 'tool_use', id: 'one', name: 'record', input: {}} : {type: 'text', text: 'done'}},
      {type: 'content_block_stop', index: 0},
      {type: 'message_delta', delta: {stop_reason: first ? 'tool_use' : 'end_turn'}, usage: {}},
      {type: 'message_stop'},
    ]
    return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
      {headers: {'content-type': 'text/event-stream'}})
  })
  await record(model.binding('model'), [picture])
  const result = JSON.parse(requests[1]!).messages.flatMap((m: {content: unknown}) => m.content)
    .find((block: {type: string}) => block.type === 'tool_result')
  assert.equal(result.tool_use_id, 'one')
  assert.deepEqual(result.content[1], {type: 'image', source: {type: 'base64', media_type: 'image/png', data: picture.toString('base64')}})
})

test('discovered WebSocket models send just the new tool result and recover a rejected cursor from local history', async t => {
  const server = new WebSocketServer({host: '127.0.0.1', port: 0})
  t.after(async () => {
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const connect = WebSocketDuplex.connect
  t.mock.method(WebSocketDuplex, 'connect', (_: URL, ...args: [AbortSignal, number, number, Record<string, string>]) =>
    connect(new URL('ws://127.0.0.1:' + address.port), ...args))
  const frames: string[] = [], requests: string[] = []
  let calls = 1
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer selected')
    socket.on('message', data => {
      const n = frames.push(data.toString())
      socket.send(JSON.stringify(n <= calls ? {type: 'response.completed', response: {id: 'reply-' + n, status: 'completed', output: [
        {type: 'function_call', call_id: 'call-' + n, name: 'record', arguments: '{}'}]}} :
        {type: 'error', status: 400, error: {type: 'invalid_request_error', message: 'Invalid `previous_response_id`.'}}))
    })
  })
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json({models: [{slug: 'new-model', visibility: 'list', prefer_websockets: true}]})
    requests.push(String(init.body))
    return sse({type: 'response.completed', response: {status: 'completed', output: [
      {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'done'}]}]}})
  })
  const {models} = await openai.discover(access, t.signal)
  await record(models[0]!.binding)
  assert.equal(frames.length, 2)
  assert.ok(frames[0]!.includes(image))
  const next = JSON.parse(frames[1]!)
  assert.equal(next.previous_response_id, 'reply-1')
  assert.deepEqual(next.input, JSON.parse(requests[0]!).input.slice(JSON.parse(frames[0]!).input.length + 1))
  assert.match(next.input[0].output, /write receipt/)
  assert.equal(requests.length, 1)
  assert.ok(requests[0]!.includes(image) && requests[0]!.includes('write receipt') && !requests[0]!.includes('previous_response_id'))

  // Each new observation fits. The two images together exceed the wire limit.
  const model = new OpenAIGeneration({model: 'small', responseModel: 'small', settings: {type: 'object'},
    inputModalities: ['text', 'image'], maxOutputTokens: 128, requestBytes: 8192, responseBytes: 8192}, access, fetch, undefined, true)
  const before = Buffer.alloc(3700, 1), after = Buffer.alloc(3700, 2)
  frames.length = requests.length = 0
  calls = 2
  await record(model.binding('small'), [before, after])
  assert.equal(frames.length, 3)
  assert.equal(requests.length, 1)
  assert.ok(frames[1]!.includes(before.toString('base64')))
  assert.equal(JSON.parse(frames[2]!).previous_response_id, 'reply-2')
  for (const wire of [frames[2]!, requests[0]!]) {
    assert.ok(Buffer.byteLength(wire) <= 8192)
    assert.ok(wire.includes(after.toString('base64')) && !wire.includes(before.toString('base64')))
  }
  assert.ok(requests[0]!.includes('1.png') && requests[0]!.includes('2.png'))
  frames.length = requests.length = 0
  calls = 1
  await record(model.binding('small'), [Buffer.alloc(8192)])
  assert.ok(frames[1]!.includes('exceeds the selected request limit'))
  assert.ok(requests[0]!.includes('1.png'))
})

for (const privateRoute of [false, true]) test(privateRoute ? 'A ZDR route never uploads files' :
  'OpenRouter reuses one session file, restores inline media on an expired ID and releases the file', async () => {
  const requests: string[] = []
  let uploads = 0, releases = 0
  const model = new OpenRouterGeneration({model: 'test', responseModel: 'test', settings: {type: 'object'},
    routing: privateRoute ? {only: ['provider/zdr']} : {}, structuredOutput: true,
    inputModalities: ['text', 'image'], maxOutputTokens: 128, requestBytes: 8192, responseBytes: 8192},
  access, async (url, init) => {
    if (init?.body instanceof FormData) {
      uploads++
      const file = init.body.get('file') as File
      assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), image)
      return Response.json({id: 'or_file_test', filename: file.name})
    }
    if (init?.method === 'DELETE') {
      assert.ok(String(url).endsWith('/files/or_file_test'))
      releases++
      return new Response(null, {status: 404})
    }
    const n = requests.push(String(init?.body))
    if (!privateRoute && n === 2) return Response.json({error: {code: 400, message: 'Invalid file_id: or_file_test'}}, {status: 400})
    const delta = n === 1 ? {tool_calls: [{index: 0, id: 'one', type: 'function', function: {name: 'record', arguments: '{}'}}]} : {content: 'done'}
    return sse({id: 'c', model: 'test', choices: [{index: 0, delta, finish_reason: n === 1 ? 'tool_calls' : 'stop'}]})
  })
  await record(model.binding('model'))
  if (privateRoute) {
    assert.equal(uploads, 0)
    assert.equal(requests.length, 2)
    assert.ok(requests.every(body => body.includes(image)))
    return
  }
  assert.equal(uploads, 1)
  assert.equal(releases, 1)
  assert.equal(requests.length, 3)
  for (const body of requests.slice(0, 2)) assert.ok(body.includes('or_file_test') && !body.includes(image))
  assert.deepEqual(JSON.parse(requests[0]!).messages[1], JSON.parse(requests[1]!).messages[1])
  assert.ok(requests[2]!.includes(image) && requests[2]!.includes('write receipt') && !requests[2]!.includes('or_file_test'))
})

test('Anthropic projects deferredTools via BM25 tool search, accepts server blocks and reports cache usage', async t => {
  const requests: Record<string, unknown>[] = []
  const model = new AnthropicGeneration({model: 'claude-sonnet-4-6', responseModel: 'claude-sonnet-4-6', settings: {type: 'object'},
    inputModalities: ['text'], maxOutputTokens: 128, requestBytes: 16384, responseBytes: 16384},
  access, async (_, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    requests.push(body)
    const first = requests.length === 1
    const events = first ? [
      {type: 'message_start', message: {type: 'message', id: 'msg-1', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null,
        usage: {input_tokens: 100, cache_read_input_tokens: 800, cache_creation_input_tokens: 50, output_tokens: 0}}},
      {type: 'content_block_start', index: 0, content_block: {type: 'server_tool_use', id: 'srvtoolu_1', name: 'tool_search_tool_bm25'}},
      {type: 'content_block_delta', index: 0, delta: {type: 'input_json_delta', partial_json: '{"query":"terminal_list"}'}},
      {type: 'content_block_stop', index: 0},
      {type: 'content_block_start', index: 1, content_block: {type: 'tool_search_tool_result', tool_use_id: 'srvtoolu_1',
        content: {type: 'tool_search_tool_search_result', tool_references: [{type: 'tool_reference', tool_name: 'terminal_list'}]}}},
      {type: 'content_block_stop', index: 1},
      {type: 'content_block_start', index: 2, content_block: {type: 'tool_use', id: 'toolu_1', name: 'terminal_list', input: {}, caller: {type: 'direct'}}},
      {type: 'content_block_stop', index: 2},
      {type: 'message_delta', delta: {stop_reason: 'tool_use'}, usage: {output_tokens: 25}},
      {type: 'message_stop'},
    ] : [
      {type: 'message_start', message: {type: 'message', id: 'msg-2', role: 'assistant', model: 'claude-sonnet-4-6', content: [], stop_reason: null,
        usage: {input_tokens: 40, cache_read_input_tokens: 960, output_tokens: 0}}},
      {type: 'content_block_start', index: 0, content_block: {type: 'text', text: 'Done'}},
      {type: 'content_block_stop', index: 0},
      {type: 'message_delta', delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 5}},
      {type: 'message_stop'},
    ]
    return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
      {headers: {'content-type': 'text/event-stream'}})
  })
  const core = {id: 'files_read', description: 'Read file.', input: {type: 'object'}, output: {type: 'object'}}
  const extra = {id: 'terminal_list', description: 'List terminals.', input: {type: 'object'}, output: {type: 'object'}}
  const first = await model.execute({signal: t.signal, input: {
    instructions: 'Work', input: 'List terminals', turns: [], notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
  }} as unknown as Parameters<AnthropicGeneration['execute']>[0])
  assert.ok('status' in first && first.status === 'completed')
  assert.deepEqual(requests[0]!.tools, [
    {type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25'},
    {name: 'files_read', description: 'Read file.', input_schema: {type: 'object'}},
    {name: 'terminal_list', description: 'List terminals.', input_schema: {type: 'object'}, defer_loading: true},
  ])
  const val = first.value as {calls: unknown[]; state: unknown; content: unknown; usage: unknown}
  assert.deepEqual(val.calls, [{id: 'toolu_1', binding: 'terminal_list', input: {}}])
  assert.deepEqual(val.usage, {inputTokens: 950, totalTokens: 975, cachedTokens: 800, cacheWriteTokens: 50})
  const second = await model.execute({signal: t.signal, input: {
    instructions: 'Work', input: 'List terminals', notifications: [], tools: [core, extra], deferredTools: ['terminal_list'],
    output: {type: 'string'}, config: {},
    turns: [{id: 't1', notifications: [], response: {content: val.content, calls: val.calls, state: val.state, usage: val.usage},
      results: [{id: 'toolu_1', outcome: {status: 'completed', value: {terminals: []}}}]}],
  }} as unknown as Parameters<AnthropicGeneration['execute']>[0])
  assert.equal('status' in second && second.status, 'completed')
  const replayAssistant = (requests[1]!.messages as {role: string; content: {type: string}[]}[])[1]!
  assert.deepEqual(replayAssistant.content.map(block => block.type), ['server_tool_use', 'tool_search_tool_result', 'tool_use'])
})
