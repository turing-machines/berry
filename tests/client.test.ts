import type {Storage} from '../clients/shared/storage.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Api, ApiError, TransportError } from '../clients/shared/api.ts'
import { Client } from '../clients/app/src/client.ts'
import {Conversation, canSend, conversationWorking, draftOf} from '../clients/app/src/conversation.ts'
import {inlineAttachment} from '../clients/app/src/attachment.ts'
import {fileQuote, workspaceFile} from '../clients/app/src/annotation.ts'
import {withProvenance} from '../machine/ports/annotation.ts'
import {isMediaPart, type Part} from '../machine/ports/content.ts'

import { Host } from '../composition/host.ts'
import {Agents} from '../machine/agents.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Json } from '../machine/memory/value.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'
import type {Navigation} from '../machine/ui/navigation.ts'
import {viewScope} from '../clients/app/src/views.ts'

const token = 'client-test-token-at-least-32-characters'
const portEvents = (url: unknown) => /\/ports\/[^/]+\/events$/.test(new URL(String(url)).pathname)

test('safe JSON observation retries transport and interrupted bodies under one allowance', async () => {
  const signals: AbortSignal[] = []
  const api = new Api({url: 'http://localhost:8080', token}, async (_url, init) => {
    signals.push(init!.signal!)
    assert.equal(init!.method, 'GET')
    if (signals.length === 1) throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}})
    if (signals.length === 2) return new Response(new ReadableStream({start(controller) {
      controller.enqueue(new TextEncoder().encode('{'))
      controller.error(new TypeError('socket closed'))
    }}))
    return Response.json({retained: true})
  })
  assert.deepEqual(await api.resource('services', AbortSignal.timeout(5000)), {retained: true})
  assert.equal(signals.length, 3)
  assert.ok(signals.every(signal => signal === signals[0]), 'Retries cannot renew the read allowance')
})

test('an event stream is closed by its reader once it answers, never cancelled in flight', async () => {
  let answer!: () => void, request: AbortSignal | undefined, closed = false
  const api = new Api({url: 'http://127.0.0.1:8080', token}, async () => {throw new Error('Ordinary requests carry no event stream')}, undefined,
    async (_url, init) => {
      request = init!.signal!
      await new Promise<void>(resolve => {answer = resolve})
      return new Response(new ReadableStream({cancel() {closed = true}}), {headers: {'content-type': 'text/event-stream'}})
    })
  const stop = new AbortController()
  const reading = (async () => {for await (const _page of api.subscribe('execution', 0, stop.signal)) { /* none */ }})()
  for (let attempt = 0; attempt < 100 && !request; attempt++) await delay(5)
  stop.abort()
  await delay(20)
  assert.equal(request!.aborted, false, 'A reader that stops before the answer does not cancel the request')
  answer()
  await assert.rejects(reading)
  assert.equal(closed, true, 'The answered stream is closed by its reader')
  assert.equal(request!.aborted, false)
})

test('transport retries never replay writes, permanent HTTP refusals or malformed JSON', async () => {
  for (const kind of ['write', 'http', 'json', 'transport']) {
    let attempts = 0
    const api = new Api({url: 'http://localhost:8080', token}, async () => {
      attempts++
      if (kind === 'http') return Response.json({error: 'Forbidden'}, {status: 403})
      if (kind === 'json') return new Response('{broken')
      throw new TypeError('secret transport text', {cause: {code: 'ECONNRESET'}})
    })
    await assert.rejects(api.resource('services', AbortSignal.timeout(5000), kind === 'write' ? {} : undefined), error => {
      if (kind === 'http') return error instanceof ApiError && error.status === 403
      if (kind === 'json') return error instanceof SyntaxError
      return error instanceof TransportError && error.code === 'ECONNRESET' && !error.message.includes('secret')
    })
    assert.equal(attempts, kind === 'transport' ? 3 : 1)
  }
})

test('temporary gateway refusal retries observation but not the same resource command', async () => {
  for (const status of [429, 503]) for (const body of [undefined, {}]) {
    let attempts = 0
    const api = new Api({url: 'http://localhost:8080', token}, async () => ++attempts === 1
      ? Response.json({error: 'Observation unavailable'}, {status}) : Response.json({ready: true}))
    if (body === undefined) {
      assert.deepEqual(await api.resource('services', AbortSignal.timeout(5000)), {ready: true})
      assert.equal(attempts, 2)
    } else {
      await assert.rejects(api.resource('services', AbortSignal.timeout(5000), body), error => error instanceof ApiError && error.status === status)
      assert.equal(attempts, 1)
    }
  }
})

test('read backoff respects a server delay and refuses delays beyond its total allowance', async () => {
  for (const retryAfter of ['2', '60', new Date(Date.now() + 120000).toUTCString()]) {
    let attempts = 0
    const started = performance.now()
    const api = new Api({url: 'http://localhost:8080', token}, async () => ++attempts === 1
      ? Response.json({error: 'Capacity'}, {status: 429, headers: {'retry-after': retryAfter}}) : Response.json({ready: true}))
    if (retryAfter === '2') {
      assert.deepEqual(await api.resource('services', AbortSignal.timeout(5000)), {ready: true})
      assert.ok(performance.now() - started >= 1900); assert.equal(attempts, 2)
    } else {
      await assert.rejects(api.resource('services', AbortSignal.timeout(5000)), error => error instanceof ApiError && error.status === 429)
      assert.equal(attempts, 1)
    }
  }
})

test('cancellation during read backoff prevents another transport attempt', async () => {
  const cancel = new AbortController()
  let attempts = 0
  const api = new Api({url: 'http://localhost:8080', token}, async () => {
    attempts++
    setTimeout(() => cancel.abort(new Error('Caller stopped observation')), 10)
    throw new TypeError('fetch failed')
  })
  await assert.rejects(api.resource('services', cancel.signal), /Caller stopped observation/)
  assert.equal(attempts, 1)
})
const chat: Binding = {
  id: 'chat', version: '1', definition: { name: 'chat', description: 'Controlled conversation transport' },
  resume: () => null,
  port: { input: true, output: true, limits: { messages: 64, bytes: 100_000, pending: 8 } },
  step: ({ messages }) => ({ state: null, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id),
    updates: messages.flatMap(message => [
      { kind: 'message' as const, content: 'Provisional text' },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'response:' + message.id, content: 'Complete answer' } } },
    ]),
  }),
}

async function until(condition: () => boolean, timeout = 2000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (condition()) return; await delay(10) }
  assert.fail('Client did not reach the expected state')
}

async function fixture(t: TestContext, request: typeof fetch = fetch, program: Binding = chat, connected: readonly Binding[] = []) {
  const clock = new SystemClock()
  const history = await History.open(new MemoryStore(), () => 'client-machine')
  const bindings = new Bindings([program, ...connected])
  const control = await Control.open(history, bindings, clock, 2)
  const permissions = connected.map(binding => binding.id)
  const entry = {target: 'chat', permissions, conversation: true as const}
  const limits = {calls: 4, steps: 32, concurrency: 2, timeout: 60_000}
  const machine = await hostAgentMachine({history, control, bindings}, entry)
  const id = await new Agents(machine, {entry, limits}, clock).start(hostAgentId('chat'), undefined, 'client-startup')
  const server = new Host(machine, {token, executionId: id, entry, limits}, clock)
  const url = await server.listen()
  const values = new Map<string, string>()
  const storage: Storage = { read: async key => values.get(key) ?? null, write: async (key, value) => { values.set(key, value) } }
  let identity = 0
  const create = () => {
    const conversation = new Client(new Api({ url, token }, request), storage, () => `message-${++identity}`)
    t.after(() => conversation.close())
    return conversation
  }
  t.after(() => server.close())
  return { machine, id, values, create, url }
}

test('slow conversation history does not lock navigation to another session', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let held = false
  const f = await fixture(t, async (url, init) => {
    if (!held && new URL(String(url)).pathname.endsWith('/history')) {
      held = true; entered.resolve()
      await Promise.race([release.promise, new Promise<void>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), {once: true})
      })])
    }
    return fetch(url, init)
  })
  const api = new Api({url: f.url, token}, fetch), signal = AbortSignal.timeout(10000)
  const {sessionId: second} = await api.startAgent(hostAgentId('chat'), 'independent-chat', signal)
  const client = f.create(), initial = client.connect()
  try {
    await entered.promise
    assert.equal(client.snapshot().status, 'connected', 'Machine readiness cannot depend on one conversation')
    await client.selectSession(second)
    assert.equal(client.snapshot().threadId, second)
    assert.equal(client.snapshot().status, 'connected')
    assert.equal(client.conversation!.snapshot().status, 'connected')
  } finally {release.resolve(); await initial}
  assert.equal(client.snapshot().threadId, second, 'Retired history cannot restore an older selection')
})

test('a refused conversation read leaves the verified machine and other sessions usable', async t => {
  let refused = false
  const f = await fixture(t, async (url, init) => {
    if (!refused && new URL(String(url)).pathname.endsWith('/history')) {
      refused = true
      return Response.json({error: 'This conversation needs recovery'}, {status: 409})
    }
    return fetch(url, init)
  })
  const client = f.create()
  await client.connect()
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.conversation!.snapshot().status, 'offline')
  const api = new Api({url: f.url, token}, fetch)
  const {sessionId: second} = await api.startAgent(hostAgentId('chat'), 'after-refusal', AbortSignal.timeout(10000))
  await client.refreshAgents()
  await client.selectSession(second)
  assert.equal(client.snapshot().threadId, second)
  assert.equal(client.conversation!.snapshot().status, 'connected')
})

test('opening Agents while the initial connection is pending cannot invalidate its identity', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let hold = true
  const f = await fixture(t, async (url, init) => {
    if (hold && new URL(String(url)).pathname === '/sessions') {
      hold = false; entered.resolve(); await release.promise
    }
    return fetch(url, init)
  })
  const client = f.create(), connecting = client.connect()
  try {
    await entered.promise
    await client.refreshAgents()
    assert.equal(client.snapshot().status, 'connecting')
    assert.equal(client.snapshot().error, undefined)
  } finally {release.resolve(); await connecting}
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().threadId, f.id)
  assert.equal(f.machine.executions.length, 1)
})

test('a retired catalog observation cannot close the replacement connection or its draft', async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let hold = false
  const f = await fixture(t, async (url, init) => {
    const response = await fetch(url, init)
    if (hold && new URL(String(url)).pathname === '/machine') {
      hold = false
      const value = await response.json()
      entered.resolve(); await release.promise
      return Response.json({...value, machineId: 'retired-observation'})
    }
    return response
  })
  const client = f.create()
  await client.connect()
  await client.conversation!.edit({text: 'Keep this draft', parts: []})
  hold = true
  const refreshing = client.refreshAgents()
  try {await entered.promise; await client.connect()}
  finally {release.resolve(); await refreshing}
  assert.equal(client.snapshot().status, 'connected')
  assert.equal(client.snapshot().error, undefined)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep this draft')
})

test('an actual scope change still refuses catalog replacement and retains the saved draft', async t => {
  let changed = false
  const f = await fixture(t, async (url, init) => {
    const response = await fetch(url, init)
    if (changed && new URL(String(url)).pathname === '/machine') {
      const value = await response.json()
      return Response.json({...value, generation: value.generation + 1})
    }
    return response
  })
  const client = f.create()
  await client.connect()
  await client.conversation!.edit({text: 'Original generation draft', parts: []})
  changed = true
  await client.refreshAgents()
  assert.equal(client.snapshot().status, 'offline')
  assert.match(client.snapshot().error!, /identity or generation changed/)
  assert.ok([...f.values.values()].some(value => value.includes('Original generation draft')))
})

test('conversation captures its destination before waiting for storage', async t => {
  const f = await fixture(t), api = new Api({url: f.url, token}, fetch)
  const info = await api.info(AbortSignal.timeout(5000))
  const agent = {...info.agents[0]!}
  const context = {machineId: info.machineId, generation: info.generation, agent, opened: false}
  const values = new Map<string, string>()
  const storage: Storage = {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}}
  const conversation = new Conversation(api, storage, () => 'captured-message', 'main', async () => undefined)
  t.after(() => conversation.close())
  const connecting = conversation.connect(context)
  context.machineId = 'different-machine'; agent.id = 'different-agent'
  await connecting
  await conversation.edit({text: 'Keep the original destination', parts: []})
  assert.equal(conversation.snapshot().machineId, info.machineId)
  assert.equal(conversation.snapshot().agentId, info.agents[0]!.id)
  assert.equal(JSON.parse(values.get(`${viewScope(info.machineId, info.generation, 'main')}/agents/${info.agents[0]!.id}`)!).draft.text, 'Keep the original destination')
  assert.ok([...values.keys()].every(key => !key.includes('different-')))
})

test('client captures draft values before asynchronous storage and exposes immutable observations', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  const attachment = {mediaType: 'image/png', raw: 'YWJj', filename: 'original.png'}
  const draft = {text: 'Original input', parts: [attachment]}
  const saving = client.conversation!.edit(draft)
  draft.text = 'Changed outside the owner'
  attachment.filename = 'changed.png'
  draft.parts.length = 0
  await saving
  assert.equal(client.conversation!.snapshot().draft.text, 'Original input')
  assert.equal((client.conversation!.snapshot().draft.parts[0] as typeof attachment).filename, 'original.png')
  assert.ok(Object.isFrozen(client.snapshot()))
  assert.ok(Object.isFrozen(client.conversation!.snapshot().draft.parts))
  assert.ok(Object.isFrozen(client.snapshot().sessions))
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  // What the draft staged comes first, then what the person typed.
  const input = client.conversation!.snapshot().messages[0]!.content as {parts: {text?: string; filename?: string}[]}
  assert.equal(input.parts[0]!.filename, 'original.png')
  assert.equal(input.parts[1]!.text, 'Original input')
  assert.ok(Object.isFrozen(input.parts[0]))
})

test('a comment on a selection takes the draft path as one ordinary message and leaves the draft', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  const conversation = client.conversation!
  await conversation.edit({text: 'Unsent draft', parts: []})
  const quoted = {text: 'Make this bigger', parts: [{text: 'Sample site'}]}
  assert.ok(canSend(conversation.snapshot(), quoted))
  await conversation.send(quoted)
  await until(() => conversation.snapshot().messages.length === 2)
  assert.deepEqual(conversation.snapshot().messages[0]!.content, {parts: [{text: 'Sample site'}, {text: 'Make this bigger'}]})
  assert.equal(conversation.snapshot().draft.text, 'Unsent draft')
  const area = {text: 'Too dark', parts: [await inlineAttachment(new Blob([new Uint8Array([137, 80, 78, 71])], {type: 'image/png'}), 'selection.png')]}
  await conversation.send(area)
  await until(() => conversation.snapshot().messages.length === 4)
  assert.deepEqual(conversation.snapshot().messages[2]!.content, {parts: [{mediaType: 'image/png', filename: 'selection.png', raw: 'iVBORw=='}, {text: 'Too dark'}]})
  assert.equal(conversation.snapshot().draft.text, 'Unsent draft')
  // The rule the composer follows: nothing is sent while an input is still on its way.
  assert.equal(canSend({...conversation.snapshot(), sending: true}, quoted), false)
  // An agent that accepts no media still takes quoted text.
  const textOnly = {...conversation.snapshot(), settings: {type: 'conversation.settings' as const, revision: 'current', options: [], attachments: []}}
  assert.equal(canSend(textOnly, area), false)
  assert.equal(canSend(textOnly, quoted), true)
})

test('staged quotes stay with the draft, in order, and are sent before the typed text; a quote alone is a message', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  await client.conversation!.edit({text: 'Use a larger heading', parts: []})
  await client.conversation!.stage([{text: 'Sample site'}])
  await client.conversation!.stage([{text: 'About'}])
  client.close()
  const reopened = f.create()
  await reopened.connect()
  const conversation = reopened.conversation!
  assert.deepEqual(conversation.snapshot().draft, {text: 'Use a larger heading', parts: [{text: 'Sample site'}, {text: 'About'}]})
  await conversation.unstage(1)
  assert.ok(canSend(conversation.snapshot(), {text: '', parts: [{text: 'Sample site'}]}))
  await conversation.send()
  await until(() => conversation.snapshot().messages.length === 2)
  assert.deepEqual(conversation.snapshot().messages[0]!.content, {parts: [{text: 'Sample site'}, {text: 'Use a larger heading'}]})
  assert.deepEqual(conversation.snapshot().draft, {text: '', parts: []})
})

test('where a staged quote and attachment came from stays with each part, through the draft to the agent', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  const machine = {machineId: 'machine-a', generation: 3}
  const text = '<h1>Sample site</h1>\n', page = workspaceFile(machine, 'workspace:main', 'sample/program/index.html')
  const quote = withProvenance({text: 'Sample site'}, [fileQuote(page, text, 4, 15)])
  const image = withProvenance({mediaType: 'image/png', raw: 'iVBORw==', filename: 'photo.png'}, [workspaceFile(machine, 'workspace:main', 'sample/photo.png', 'image/png')])
  const draft = {text: 'Like this', parts: [quote, image]}
  await client.conversation!.edit(draft)
  client.close()
  const reopened = f.create()
  await reopened.connect()
  const conversation = reopened.conversation!
  assert.deepEqual(conversation.snapshot().draft, draft)
  await conversation.send()
  await until(() => conversation.snapshot().messages.length === 2)
  const sent = conversation.snapshot().messages[0]!.content as {parts: readonly Part[]}
  assert.deepEqual(sent, {parts: [quote, image, {text: 'Like this'}]})
  // Read back, the message is the draft it was sent from.
  assert.deepEqual(draftOf(sent), draft)
  assert.deepEqual(sent.parts.filter(isMediaPart), [image])
})

test('client replays media and complete answers after reconnect without duplicating streamed text or losing a draft', async t => {
  const f = await fixture(t)
  const client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'Inspect this', parts: [{ mediaType: 'image/png', raw: 'YWJj', filename: 'sample.png' }] })
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.equal(client.conversation!.snapshot().preview, '')
  assert.equal(client.conversation!.snapshot().messages[1]!.content, 'Complete answer')
  const messages = client.conversation!.snapshot().messages
  await client.conversation!.edit({ text: 'Keep this draft', parts: [] })
  client.close()
  const reopened = f.create()
  await reopened.connect()
  await until(() => reopened.conversation!.snapshot().messages.length === 2)
  assert.deepEqual(reopened.conversation!.snapshot().messages, messages)
  assert.equal(reopened.conversation!.snapshot().draft.text, 'Keep this draft')
  assert.equal(f.machine.executions.length, 1)
  await f.machine.cancel(reopened.snapshot().executionId!)
  await until(() => reopened.snapshot().execution?.outcome?.status === 'cancelled')
  await reopened.conversation!.send()
  assert.notEqual(reopened.snapshot().executionId, f.id)
  await until(() => reopened.conversation!.snapshot().messages.length === 4)
  assert.deepEqual(reopened.conversation!.snapshot().messages.slice(0, 2), messages)
  const resumed = reopened.snapshot().executionId!
  assert.equal(f.machine.inspect(resumed).previousExecutionId, f.id)
  reopened.close()
  const again = f.create()
  await again.connect()
  await until(() => again.conversation!.snapshot().messages.length === 4)
  assert.equal(again.snapshot().executionId, resumed)
  assert.equal(f.machine.executions.length, 2)
})

test('Stop response preserves background work, partial text and the draft through the public client API and reopening', async t => {
  const foreground=Promise.withResolvers<void>(), background=Promise.withResolvers<void>()
  const signals=new Map<string,AbortSignal>()
  const connected:Binding[]=([['foreground',foreground],['background',background]] as const).map(([name,gate])=>({id:name,version:'1',
    tool:{definition:{name,description:'Controlled response lifetime'},execute:async(_args,call)=>{
      signals.set(name,call.signal);await gate.promise;return {isError:false,content:name+' finished'}
    }}}))
  t.after(()=>{foreground.resolve();background.resolve()})
  const program:Binding={...chat,
    interrupt:()=>({state:'interrupted',updates:[{kind:'message',content:{type:'response.interrupted'}}]}),
    step:({state,messages,results})=>({state:messages.length?'started':state,consume:results.map(result=>result.id),
      consumeMessages:messages.map(message=>message.id),calls:messages.length&&state===null
        ?[{target:'background',async:true},{target:'foreground'}]:[],wait:!messages.length||state!==null,
      updates:messages.length?[{kind:'message',content:state===null?'Already visible skyline.':
        {type:'response.completed',response:{id:'revised',content:'Continuing the original work.'}}}]
        :results.length?[{kind:'message',content:{type:'response.completed',response:{id:'finished',content:'Original background finished.'}}}]:[]})}
  const f=await fixture(t,fetch,program,connected),client=f.create()
  await client.connect()
  await client.conversation!.edit({text:'Create the site',parts:[]});await client.conversation!.send()
  await until(()=>signals.size===2&&client.conversation!.snapshot().preview==='Already visible skyline.')
  const original=f.machine.inspect(f.id).calls.find(call=>call.async)!
  await client.conversation!.edit({text:'Use a blue skyline',parts:[]})
  await client.conversation!.stop()
  await until(()=>client.conversation!.snapshot().messages.some(message=>message.content==='Already visible skyline.'))
  assert.equal(client.conversation!.snapshot().preview,'')
  assert.equal(client.conversation!.snapshot().draft.text,'Use a blue skyline')
  assert.equal(signals.get('foreground')!.aborted,true)
  assert.equal(signals.get('background')!.aborted,false)
  assert.equal(f.machine.inspect(f.id).calls.find(call=>call.id===original.id)!.outcome,null)
  await until(()=>client.conversation!.snapshot().execution?.waitingInput===true)
  assert.equal(conversationWorking(client.conversation!.snapshot()),true,'Work the conversation still awaits keeps it working, and Stop stays offered for it')
  foreground.resolve()
  client.close()
  const reopened=f.create();await reopened.connect()
  assert.equal(reopened.conversation!.snapshot().messages.filter(message=>message.content==='Already visible skyline.').length,1)
  await reopened.conversation!.send()
  await until(()=>reopened.conversation!.snapshot().messages.some(message=>message.content==='Continuing the original work.'))
  assert.equal(reopened.snapshot().executionId,f.id)
  assert.equal(f.machine.executions.length,1)
  background.resolve()
  await until(()=>reopened.conversation!.snapshot().messages.some(message=>message.content==='Original background finished.'))
  assert.equal(f.machine.inspect(f.id).calls.filter(call=>call.async).length,1)
})

test('lost input acknowledgement keeps one identity across retry and authoritative replay clears pending delivery', async t => {
  let streams = false, lose = true
  const sent: string[] = []
  const request: typeof fetch = async (url, init) => {
    if (portEvents(url) && !streams) return new Response(new ReadableStream({
      start(controller) { init!.signal!.addEventListener('abort', () => controller.close(), { once: true }) },
    }), { headers: { 'content-type': 'text/event-stream' } })
    const response = await fetch(url, init)
    if (String(url).endsWith('/messages')) {
      sent.push(JSON.parse(init!.body as string).messages[0].id)
      if (lose) { lose = false; await response.text(); throw new Error('Lost input acknowledgement') }
    }
    return response
  }
  const f = await fixture(t, request), client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'Send once', parts: [] })
  await client.conversation!.send()
  assert.ok(client.conversation!.snapshot().pending)
  await client.conversation!.send()
  assert.deepEqual(sent, ['message-1', 'message-1'])
  streams = true
  await client.connect()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 1)
})

test('retrying a lost input receipt after completion does not resume or repeat the accepted message', async t => {
  let lose = true
  const request: typeof fetch = async (url, init) => {
    if (portEvents(url)) return new Response(new ReadableStream({
      start(controller) {init!.signal!.addEventListener('abort', () => controller.close(), {once: true})},
    }), {headers: {'content-type': 'text/event-stream'}})
    const response = await fetch(url, init)
    if (String(url).endsWith('/messages') && lose) {
      lose = false
      await response.text()
      throw new Error('Lost accepted input receipt')
    }
    return response
  }
  const terminal: Binding = {...chat, step: ({messages}) => ({state: null, consume: [], calls: [],
    consumeMessages: messages.map(message => message.id),
    ...(messages.length ? {result: {status: 'completed' as const, content: 'Original response'}} : {wait: true}),
  })}
  const f = await fixture(t, request, terminal), client = f.create()
  await client.connect()
  await client.conversation!.edit({text: 'Accept once', parts: []})
  await client.conversation!.send()
  assert.ok(client.conversation!.snapshot().pending)
  await until(() => f.machine.inspect(f.id).outcome !== null)
  await client.conversation!.send()
  assert.equal(f.machine.queries.latest(f.id), f.id, 'A receipt retry must not create another continuation')
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 1)
})

test('terminal replay returns an unaccepted message to the draft and next send continues the same history', async t => {
  const f = await fixture(t)
  await f.machine.cancel(f.id)
  f.values.set(`${viewScope(f.machine.id, f.machine.generation, 'main')}/threads/${f.id}`, JSON.stringify({ executionId: f.id, draft: { text: 'New draft', parts: [] },
    pending: { id: 'never-accepted', content: 'Unsent message' } }))
  const client = f.create()
  await client.connect()
  await until(() => client.conversation!.snapshot().pending === undefined)
  assert.equal(client.conversation!.snapshot().draft.text, 'Unsent message\nNew draft')
  await client.conversation!.send()
  assert.notEqual(client.snapshot().executionId, f.id)
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.equal(client.conversation!.snapshot().messages[0]!.content, 'Unsent message\nNew draft')
})

test('session choices share the ordinary durable outbox without sending or replacing the user draft', async t => {
  const settings = {type: 'conversation.settings', revision: 'original', attachments: [],
    options: [{id: 'focus', name: 'Focus', type: 'boolean', value: false}]}
  const program: Binding = {...chat, step: ({state, messages}) => ({state: true, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: !state ? [{kind: 'message', content: settings}] : messages.map(() => ({
      kind: 'message', content: {...settings, revision: 'confirmed', options: [{...settings.options[0]!, value: true}]},
    }))})}
  let lose = true
  const request: typeof fetch = async (url, init) => {
    const response = await fetch(url, init)
    if (String(url).endsWith('/messages') && lose) {lose = false; await response.text(); throw new Error('Lost setting acknowledgement')}
    return response
  }
  const f = await fixture(t, request, program), client = f.create()
  await client.connect()
  await until(() => client.conversation!.snapshot().settings?.revision === 'original')
  await client.conversation!.edit({text: 'Keep this draft', parts: [{mediaType: 'text/plain', raw: 'YWJj'}]})
  await client.conversation!.configure('focus', true)
  await until(() => client.conversation!.snapshot().settings?.revision === 'confirmed')
  const records = (await f.machine.read(f.id)).records.filter(record => record.direction === 'input')
  assert.equal(records.length, 1)
  assert.deepEqual(records[0]!.content, {type: 'conversation.configure', revision: 'original', id: 'focus', value: true})
  assert.equal(client.conversation!.snapshot().messages.length, 0, 'Control inputs are retained without appearing as raw JSON chat bubbles')
  client.close()
  const restored = f.create(); await restored.connect()
  await until(() => restored.conversation!.snapshot().settings?.revision === 'confirmed')
  assert.equal(restored.conversation!.snapshot().draft.text, 'Keep this draft')
  assert.equal(restored.conversation!.snapshot().draft.parts.length, 1)
  assert.equal(restored.conversation!.snapshot().pending, undefined)
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 1)
  await f.machine.cancel(restored.snapshot().executionId!)
})

test('settings invalidation retains observed controls, blocks stale changes and accepts the confirmed replacement', async t => {
  const release = Promise.withResolvers<void>()
  t.after(() => release.resolve())
  const ready = {type: 'conversation.settings', revision: 'original', attachments: ['image'],
    options: [{id: 'focus', name: 'Focus', type: 'boolean', value: false}]}
  const worker: Binding = {id: 'apply-setting', version: '1', tool: {definition: {name: 'apply-setting', description: 'Delayed setting acknowledgement'},
    execute: async () => {await release.promise; return {isError: false, content: null}}}}
  const program: Binding = {...chat, step: ({state, messages, results}) => {
    if (!state) return {state: true, consume: [], consumeMessages: [], calls: [], wait: true, updates: [{kind: 'message', content: ready}]}
    if (messages.length) return {state: true, consume: [], consumeMessages: messages.map(message => message.id), calls: [{target: 'apply-setting'}], wait: true,
      updates: [{kind: 'message', content: {type: 'conversation.settings', revision: null, options: [], attachments: []}},
        {kind: 'progress', content: {type: 'conversation.activity', state: 'preparing'}}]}
    return {state: true, consume: results.map(result => result.id), consumeMessages: [], calls: [], wait: true,
      updates: [{kind: 'message', content: {...ready, revision: 'confirmed', options: [{...ready.options[0]!, value: true}]}}]}
  }}
  const f = await fixture(t, fetch, program, [worker]), client = f.create()
  await client.connect()
  await until(() => client.conversation!.snapshot().settings?.revision === 'original')
  await client.conversation!.edit({text: 'Unsent draft', parts: []})
  await client.conversation!.configure('focus', true)
  await until(() => f.machine.executions.some(execution => execution.calls.some(call => call.target?.definition.name === 'apply-setting' && !call.outcome)))
  await until(() => client.conversation!.snapshot().activity === 'preparing')
  const waiting = client.conversation!.snapshot()
  assert.equal(waiting.settings?.revision, null)
  assert.deepEqual(waiting.settings?.options, ready.options)
  assert.deepEqual(waiting.settings?.attachments, ready.attachments)
  await client.conversation!.configure('focus', true)
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 1)
  release.resolve()
  await until(() => client.conversation!.snapshot().settings?.revision === 'confirmed')
  assert.equal(client.conversation!.snapshot().settings!.options[0]!.value, true)
  assert.equal(client.conversation!.snapshot().draft.text, 'Unsent draft')
  await f.machine.cancel(client.snapshot().executionId!)
})

test('recorded recovery prevents sending into an interrupted session and retains the draft across reopening', async t => {
  const settings = {type: 'conversation.settings', revision: null, options: [], attachments: [],
    recovery: 'new-conversation', notice: 'Start a new conversation to continue.'}
  const program: Binding = {...chat, step: ({messages}) => ({state: true, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: [{kind: 'message', content: settings}]})}
  const f = await fixture(t, undefined, program), client = f.create()
  await client.connect()
  await until(() => client.conversation!.snapshot().settings?.recovery === 'new-conversation')
  await client.conversation!.edit({text: 'Keep my next task', parts: []})
  await client.conversation!.send()
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 0)
  assert.equal(client.conversation!.snapshot().draft.text, 'Keep my next task')
  client.close()
  const restored = f.create(); await restored.connect()
  await until(() => restored.conversation!.snapshot().settings?.recovery === 'new-conversation')
  await restored.conversation!.send()
  assert.equal(restored.conversation!.snapshot().draft.text, 'Keep my next task')
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 0)
})

test('same-execution idle observations clear working without another output message, including reopening', async t => {
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let uses=0
  const worker:Binding={id:'worker',version:'1',tool:{definition:{name:'worker',description:'Controlled setup and turn'},execute:async()=>{
    await gates[uses++]!.promise;return {isError:false,content:null}
  }}}
  const program:Binding={...chat,step:({state,messages,results})=>{
    if(!state || messages.length)return {state:'working',consume:[],calls:[{target:'worker'}],wait:true,
      consumeMessages:messages.map(message=>message.id),updates:[{kind:!state?'message':'progress',content:{type:'conversation.activity',state:!state?'preparing':'responding'}},
        ...messages.map(message=>({kind:'message' as const,content:{type:'response.completed',response:{id:message.id+':answer',content:'Retained answer'}}}))]}
    return {state:'idle',consume:results.map(result=>result.id),calls:[],wait:true}
  }}
  const f=await fixture(t,fetch,program,[worker]),client=f.create();await client.connect()
  await until(()=>client.conversation!.snapshot().activity==='preparing')
  assert.equal(conversationWorking(client.conversation!.snapshot()),false)
  gates[0]!.resolve()
  await until(()=>client.conversation!.snapshot().execution?.status==='idle',4000)
  await client.conversation!.edit({text:'Work',parts:[]});await client.conversation!.send()
  await until(()=>conversationWorking(client.conversation!.snapshot()))
  gates[1]!.resolve()
  await until(()=>client.conversation!.snapshot().execution?.status==='idle',4000)
  assert.equal(conversationWorking(client.conversation!.snapshot()),false)
  client.close();const restored=f.create();await restored.connect()
  assert.equal(restored.conversation!.snapshot().messages.length,2)
  assert.equal(conversationWorking(restored.conversation!.snapshot()),false)
})

// Run 20261016-073244: after sending, the feed showed nothing until the agent
// reported its turn, because the previous turn's "waiting" still described it.
test('a delivered message is work until the conversation reports again, even after its last turn said it waits', async t => {
  const gate=Promise.withResolvers<void>()
  const worker:Binding={id:'worker',version:'1',tool:{definition:{name:'worker',description:'Controlled turn'},execute:async()=>{await gate.promise;return {isError:false,content:null}}}}
  const waiting={kind:'progress' as const,content:{type:'conversation.activity',state:'waiting'}}
  const program:Binding={...chat,step:({state,messages,results})=>{
    if(!state)return {state:'waiting',consume:[],calls:[],wait:true,updates:[waiting]}
    if(messages.length)return {state:'working',consume:[],calls:[{target:'worker'}],wait:true,consumeMessages:messages.map(message=>message.id)}
    return {state:'waiting',consume:results.map(result=>result.id),calls:[],wait:true,updates:results.length?[waiting]:[]}
  }}
  const f=await fixture(t,fetch,program,[worker]),client=f.create();await client.connect()
  await until(()=>client.conversation!.snapshot().activity==='waiting')
  assert.equal(conversationWorking(client.conversation!.snapshot()),false)
  await client.conversation!.edit({text:'Work',parts:[]});await client.conversation!.send()
  await until(()=>client.conversation!.snapshot().messages.some(message=>message.role==='user'))
  assert.equal(conversationWorking(client.conversation!.snapshot()),true,'The person sees their message being worked on before the agent reports')
  gate.resolve()
  await until(()=>client.conversation!.snapshot().activity==='waiting' && !conversationWorking(client.conversation!.snapshot()),4000)
})

for (const accepted of [false,true]) test(`explicit native restart survives ${accepted?'acknowledgement':'delivery'} loss, keeps the same thread and preserves the draft`, async t => {
  const settings={type:'conversation.settings',revision:null,options:[],attachments:[],recovery:'restart-session'}
  const program:Binding={...chat,step:({state,messages})=>({state:true,consume:[],calls:[],wait:true,
    consumeMessages:messages.map(message=>message.id),updates:!state?[{kind:'message',content:settings}]:messages.map(()=>({kind:'message',
      content:{type:'conversation.settings',revision:'ready',options:[],attachments:[]}}))})}
  let lose=true
  const sent:string[]=[]
  const request:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/messages')){
      sent.push(JSON.parse(String(init!.body)).id)
      if(lose&&!accepted){lose=false;throw new Error('Lost restart delivery')}
    }
    const response=await fetch(url,init)
    if(String(url).endsWith('/messages')&&lose){lose=false;await response.text();throw new Error('Lost restart acknowledgement')}
    return response
  }
  const f=await fixture(t,request,program),client=f.create();await client.connect()
  await until(()=>client.conversation!.snapshot().settings?.recovery==='restart-session')
  await client.conversation!.edit({text:'Keep my next task',parts:[]})
  await client.conversation!.send()
  assert.equal((await f.machine.read(f.id)).records.filter(record=>record.direction==='input').length,0)
  await client.conversation!.restartSession()
  if(!accepted){
    assert.ok(client.conversation!.snapshot().pending)
    assert.equal((await f.machine.read(f.id)).records.filter(record=>record.direction==='input').length,0)
    await client.conversation!.send()
    assert.equal(sent.length,2);assert.equal(sent[0],sent[1])
  }
  await until(()=>client.conversation!.snapshot().settings?.revision==='ready')
  assert.equal(client.conversation!.snapshot().threadId,f.id)
  assert.equal(client.conversation!.snapshot().messages.length,0)
  assert.equal(client.conversation!.snapshot().draft.text,'Keep my next task')
  const records=(await f.machine.read(f.id)).records.filter(record=>record.direction==='input')
  assert.equal(records.length,1);assert.deepEqual(records[0]!.content,{type:'conversation.restart'})
  client.close();const restored=f.create();await restored.connect()
  assert.equal(restored.conversation!.snapshot().draft.text,'Keep my next task')
  assert.equal(restored.conversation!.snapshot().messages.length,0)
})

test('an unaccepted setting change is not restored as draft text or replayed into a continuation', async t => {
  const f = await fixture(t)
  await f.machine.cancel(f.id)
  f.values.set(`${viewScope(f.machine.id, f.machine.generation, 'main')}/threads/${f.id}`, JSON.stringify({executionId: f.id, draft: {text: 'Original draft', parts: []},
    pending: {id: 'unaccepted-setting', content: {type: 'conversation.configure', revision: 'old', id: 'mode', value: 'different'}}}))
  const client = f.create(); await client.connect()
  await until(() => client.conversation!.snapshot().pending === undefined)
  assert.equal(client.conversation!.snapshot().draft.text, 'Original draft')
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 0)
})

test('closing a client during storage prevents the delayed send from reaching the machine', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'Do not dispatch after close', parts: [] })
  const sent = client.conversation!.send()
  client.close()
  await sent
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 0)
})

test('stream parser rejects a skipped cursor rather than silently dropping conversation history', async () => {
  const api = new Api({ url: 'http://127.0.0.1:8080', token }, async () => new Response(
    'id: 2\ndata: {"records":[],"cursor":2,"more":false,"outcome":null}\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  await assert.rejects(async () => { for await (const _page of api.subscribe('execution', 0, AbortSignal.timeout(2000))) {} }, /skipped/)
})

test('observation recovers after more than three failures without clearing the chat or draft', async t => {
  let remaining = 0, attempts = 0, stream: AbortController | undefined
  const cursors: number[] = []
  const request: typeof fetch = async (url, init) => {
    if (!portEvents(url)) return fetch(url, init)
    attempts++
    cursors.push(Number(new URL(String(url)).searchParams.get('after')))
    if (remaining-- > 0) throw new TypeError('Failed to fetch')
    stream = new AbortController()
    return fetch(url, { ...init, signal: AbortSignal.any([init!.signal!, stream.signal]) })
  }
  const f = await fixture(t, request), client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'First message', parts: [] })
  await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 2)
  const messages = client.conversation!.snapshot().messages
  await client.conversation!.edit({ text: 'Keep this draft', parts: [] })
  const conversation = client.conversation!
  const observed: ReturnType<typeof conversation.snapshot>[] = []
  conversation.subscribe(() => observed.push(conversation.snapshot()))
  remaining = 3
  stream!.abort()
  await until(() => conversation.snapshot().status === 'connecting')
  await f.machine.send(f.id, { id: 'accepted-while-disconnected', content: 'Recorded during the outage' })
  await until(() => attempts === 5 && conversation.snapshot().status === 'connected' && conversation.snapshot().messages.length === 4, 12_000)
  assert.ok(observed.every(state => !state.error && state.messages.length >= 2 && state.draft.text === 'Keep this draft'))
  assert.deepEqual(client.conversation!.snapshot().messages.slice(0, 2), messages)
  assert.ok(cursors.slice(1).every(cursor => cursor === 3), 'Recovery must start at the last applied cursor')
  assert.equal(f.machine.executions.length, 1)
  assert.equal((await f.machine.read(f.id)).records.filter(record => record.direction === 'input').length, 2)
  // Successful observation resets the retry budget even across many later sleeps.
  for (let cycle = 0; cycle < 4; cycle++) {
    const before = attempts
    stream!.abort()
    await until(() => attempts === before + 1 && conversation.snapshot().status === 'connected')
  }
  assert.ok(observed.every(state => !state.error && state.status !== 'offline'))
})

test('wake-up replaces a stalled stream without cancelling a pending send or losing edits', async t => {
  const streams: {closed: boolean}[] = []
  let stalled = true, release!: () => void, sending = false
  const sent: string[] = []
  const request: typeof fetch = async (url, init) => {
    if (portEvents(url)) {
      // Each stream records whether its reader closed it.
      const stream = {closed: false}, reader = (stalled ? new ReadableStream<Uint8Array>() : (await fetch(url, init)).body!).getReader()
      streams.push(stream)
      return new Response(new ReadableStream({
        async pull(controller) {const chunk = await reader.read(); if (chunk.done) controller.close(); else controller.enqueue(chunk.value)},
        cancel(reason) {stream.closed = true; return reader.cancel(reason)},
      }), {headers: {'content-type': 'text/event-stream'}})
    }
    if (String(url).endsWith('/messages')) {
      sending = true
      sent.push(JSON.parse(init!.body as string).messages[0].id)
      await new Promise<void>(done => { release = done })
      assert.equal(init!.signal!.aborted, false, 'Wake-up must not cancel the submission lifetime')
    }
    return fetch(url, init)
  }
  const f = await fixture(t, request), client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'Send once', parts: [] })
  const pending = client.conversation!.send()
  await until(() => sending)
  await client.conversation!.edit({ text: 'Still editing', parts: [] })
  stalled = false
  client.refresh()
  client.refresh()
  await until(() => streams.length === 3)
  await until(() => streams.slice(0, -1).every(stream => stream.closed))
  assert.equal(streams.at(-1)!.closed, false)
  assert.equal(client.conversation!.snapshot().sending, true)
  assert.equal(client.conversation!.snapshot().draft.text, 'Still editing')
  release()
  await pending
  await until(() => client.conversation!.snapshot().messages.length === 2)
  assert.deepEqual(sent, ['message-1'])
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal(client.conversation!.snapshot().draft.text, 'Still editing')
  client.close()
  client.refresh()
  await until(() => streams.every(stream => stream.closed))
  assert.equal(streams.length, 3)
})

test('initial transport failure retries automatically and closing cancels a pending retry', async t => {
  let reachable = false, attempts = 0
  const request: typeof fetch = async (url, init) => {
    attempts++
    if (!reachable) throw new TypeError('Failed to fetch')
    return fetch(url, init)
  }
  const f = await fixture(t, request), client = f.create()
  const connecting = client.connect()
  await until(() => attempts === 1)
  assert.equal(client.snapshot().error, undefined)
  reachable = true
  await connecting
  assert.equal(client.snapshot().status, 'connected')
  client.close()
  reachable = false
  const closed = f.create()
  const retrying = closed.connect()
  await until(() => closed.snapshot().status === 'connecting')
  closed.close()
  await retrying
  const before = attempts
  await delay(600)
  assert.equal(attempts, before)
  assert.equal(closed.snapshot().status, 'closed')
})

test('authentication and malformed streams require attention instead of endless retries', async t => {
  for (const status of [401, 200]) {
    let attempts = 0
    const request: typeof fetch = async (url, init) => {
      if (!portEvents(url)) return fetch(url, init)
      attempts++
      return status === 401 ? Response.json({ error: 'Access denied' }, { status }) : new Response(
        'id: 2\ndata: {"records":[],"cursor":2,"more":false,"outcome":null}\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }
    const f = await fixture(t, request), client = f.create()
    await client.connect()
    await until(() => client.conversation!.snapshot().status === 'offline')
    assert.match(client.conversation!.snapshot().error!, status === 401 ? /Access denied/ : /skipped/)
    client.refresh()
    await delay(600)
    assert.equal(attempts, 1)
    client.close()
  }
})

test('only newly observed presentations can open once; history, reconnect and view remount remain inert', async t => {
  const source={surface:'surface:'+'a'.repeat(64),revision:1}
  const program:Binding={...chat,step:({messages})=>({state:null,consume:[],calls:[],wait:true,consumeMessages:messages.map(m=>m.id),
    updates:messages.flatMap(()=>[
      {kind:'message' as const,content:'Visible unfinished answer'},
      {kind:'message' as const,content:{presentation:[source]}},
    ])})}
  const f=await fixture(t,fetch,program), client=f.create()
  await client.connect()
  // Wait for the initial subscription page, which is replay rather than fresh work.
  await delay(30)
  await client.conversation!.edit({text:'Show a form',parts:[]});await client.conversation!.send()
  const isPresentation=(m:{content:Json})=>typeof m.content==='object' && m.content!==null && 'presentation' in m.content
  await until(()=>client.conversation!.snapshot().messages.some(isPresentation))
  const id=client.conversation!.snapshot().messages.find(isPresentation)!.id
  assert.equal(client.conversation!.snapshot().preview,'Visible unfinished answer')
  assert.equal(client.conversation!.claimPresentation(id,0),true)
  assert.equal(client.conversation!.claimPresentation(id,0),false,'Closing or remounting does not reopen the view')
  client.close()
  const reopened=f.create();await reopened.connect()
  assert.equal(reopened.conversation!.claimPresentation(id,0),false)
  assert.deepEqual(reopened.conversation!.snapshot().messages.find(m=>m.id===id)?.content,{presentation:[source]})
  await f.machine.cancel(reopened.snapshot().executionId!)
})

test('workspace navigation follows only the originating view and is inert after replay, even after its input acknowledgement', async t => {
  let thread = '', generation = 0, machineId = ''
  const program: Binding = {...chat, step: ({messages}) => ({state: null, consume: [], calls: [], wait: true, consumeMessages: messages.map(message => message.id),
    updates: messages.map(message => ({kind: 'message' as const, content: {type: 'ui.navigation', call: 'accepted:' + message.id, execution: thread, title: 'Original work',
      trigger: {thread, message: message.id}, destination: {machineId, generation, kind: 'thread', id: thread}}}))})}
  const f = await fixture(t, fetch, program), client = f.create(), observer = f.create()
  thread = f.id; generation = f.machine.generation; machineId = f.machine.id
  await client.connect(); await observer.connect(); await delay(30)
  await client.conversation!.edit({text: 'Open this work', parts: []}); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.some(message => message.role === 'navigation') && observer.conversation!.snapshot().messages.some(message => message.role === 'navigation'))
  const message = client.conversation!.snapshot().messages.find(message => message.role === 'navigation')!
  assert.equal(client.conversation!.snapshot().pending, undefined)
  assert.equal(await observer.conversation!.claimNavigation(message.id, message.content as Navigation), false)
  assert.equal(await client.conversation!.claimNavigation(message.id, message.content as Navigation), true)
  assert.equal(await client.conversation!.claimNavigation(message.id, message.content as Navigation), false)
  client.close(); const restored = f.create(); await restored.connect()
  assert.equal(await restored.conversation!.claimNavigation(message.id, message.content as Navigation), false)
  await f.machine.cancel(f.id)
})

test('a completed structured response consolidates its streamed fragments into one presentation', async t => {
  const content={presentation:[{surface:'surface:'+'b'.repeat(64),revision:1}]}
  const program:Binding={...chat,step:({messages})=>({state:null,consume:[],calls:[],wait:true,consumeMessages:messages.map(m=>m.id),
    updates:messages.flatMap(message=>[
      {kind:'message' as const,content:'A streamed structured answer'},
      {kind:'message' as const,content:{type:'response.completed',response:{id:'response:'+message.id,content}}},
    ])})}
  const f=await fixture(t,fetch,program),client=f.create()
  await client.connect()
  await client.conversation!.edit({text:'Show a form',parts:[]});await client.conversation!.send()
  await until(()=>client.conversation!.snapshot().messages.length===2)
  assert.equal(client.conversation!.snapshot().preview,'')
  assert.deepEqual(client.conversation!.snapshot().messages[1]!.content,content)
  await f.machine.cancel(client.snapshot().executionId!)
})

// The conversation's own progress records and the builder's lines, forwarded as
// the words of a connected child, group into one running progress account; the
// assistant's own answer remains a message, and a child's streamed fragment
// never types as the assistant.
test('own progress and lines of connected work group into one progress message beside the assistant answer', async t => {
  const worker: Binding = { id: 'worker', version: '1', definition: { name: 'worker', description: 'Connected work' },
    port: { input: false, output: true, limits: { messages: 64, bytes: 100_000, pending: 8 } },
    step: () => ({ state: null, consume: [], calls: [], result: { status: 'completed', content: 'done' }, updates: [
      { kind: 'message' as const, content: 'fragment of a line' },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'w1', content: 'Checking the workspace.' } } },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'w2', content: 'Building the candidate.' } } },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'w3', content: 'Building the candidate.\n\n' } } },
      { kind: 'message' as const, content: { type: 'response.completed', response: { id: 'w4', content: '\n' } } },
    ] }) }
  const program: Binding = { ...chat, step: ({ state, messages, calls, results }) => {
    if (messages.length) return { state: 'working', consume: [], calls: [{ target: 'worker', output: true }], consumeMessages: messages.map(message => message.id),
      updates: [{ kind: 'progress' as const, content: ' Starting the work.\n' }, { kind: 'progress' as const, content: { type: 'retry', attempt: 1 } }] }
    if (state !== 'working') return { state: null, consume: [], calls: [], wait: true }
    if (calls.some(call => !call.outcome)) return { state, consume: [], calls: [] }
    return { state: null, consume: results.map(result => result.id), calls: [], wait: true,
      updates: [{ kind: 'message' as const, content: { type: 'response.completed', response: { id: 'answer', content: 'Complete answer' } } }] }
  } }
  const f = await fixture(t, fetch, program, [worker]), client = f.create()
  await client.connect()
  await client.conversation!.edit({ text: 'Build it', parts: [] }); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 3)
  const [, activity, answer] = client.conversation!.snapshot().messages
  assert.equal(activity!.role, 'activity')
  assert.deepEqual(activity!.role === 'activity' && activity!.content.map(entry => 'text' in entry && entry.text), ['Starting the work.', 'Checking the workspace.', 'Building the candidate.'], 'A verbatim repeat is shown once; surrounding whitespace is not part of a step; an empty line or a structured progress value is not shown')
  assert.deepEqual({ role: answer!.role, content: answer!.content }, { role: 'assistant', content: 'Complete answer' })
  assert.equal(client.conversation!.snapshot().preview, '')
  // Replay after reconnect groups the same lines again, once.
  const again = f.create()
  await again.connect()
  await until(() => again.conversation!.snapshot().messages.length === 3)
  assert.deepEqual(again.conversation!.snapshot().messages.map(message => message.role), ['user', 'activity', 'assistant'])
  await f.machine.cancel(client.snapshot().executionId!)
})

test('connected agent content parts remain attachments through output and replay',async t=>{
  const content={parts:[{mediaType:'video/mp4',filename:'original.mp4',url:'https://example.test/original.mp4'}]}
  const worker:Binding={id:'worker',version:'1',definition:{name:'worker',description:'Deliver files'},
    port:{input:false,output:true,limits:{messages:16,bytes:100000,pending:4}},
    step:()=>({state:null,consume:[],calls:[],result:{status:'completed',content:null},updates:[
      {kind:'message',content},{kind:'message',content:{type:'response.completed',response:{id:'file-answer',content:'Done.\n```attachments\n'+JSON.stringify(content)+'\n```'}}}]})}
  const program:Binding={...chat,step:({messages,results})=>({state:null,consume:results.map(result=>result.id),consumeMessages:messages.map(message=>message.id),
    calls:messages.length?[{target:'worker',output:true}]:[],wait:true})}
  const f=await fixture(t,fetch,program,[worker]),client=f.create()
  await client.connect();await client.conversation!.edit({text:'Make a video',parts:[]});await client.conversation!.send()
  await until(()=>client.conversation!.snapshot().messages.length===3)
  const held=client.conversation!.snapshot().messages
  assert.deepEqual(held.map(message=>message.role),['user','assistant','assistant'])
  assert.deepEqual(held[1]!.content,content)
  const again=f.create();await again.connect()
  await until(()=>again.conversation!.snapshot().messages.length===3)
  assert.deepEqual(again.conversation!.snapshot().messages,held)
  await f.machine.cancel(client.snapshot().executionId!)
})

test('what another thread answers here is its answer, never the person\'s message, including after reconnect', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  const output = {type: 'thread.output', thread: 'recipient', execution: 'recipient', sequence: 2,
    value: {type: 'response.completed', response: {id: 'recipient-answer', content: 'Original recipient answer'}}}
  const source = {execution: 'sender', thread: 'sender', call: 'subscription'}
  await f.machine.send(f.id, {id: 'user-data', content: output})
  await f.machine.send(f.id, {id: 'agent-message', source, content: 'A message from another agent'})
  await f.machine.send(f.id, {id: 'notification', source, correlation: 'observe:' + '2'.repeat(64), content: output})
  await f.machine.send(f.id, {id: 'completion', source, correlation: 'observe:' + '3'.repeat(64),
    content: {type: 'thread.completed', thread: 'recipient', execution: 'recipient', status: 'failed', value: 'Recipient stopped'}})
  await until(() => client.conversation!.snapshot().messages.filter(item => item.role === 'assistant').length === 4)
  assert.deepEqual(client.conversation!.snapshot().messages.filter(item => item.role === 'user').map(item => item.content),
    [output, 'A message from another agent'], 'Content without a sender, and ordinary inter-agent messages, remain messages')
  assert.deepEqual(client.conversation!.snapshot().messages.filter(item => item.role === 'answer').map(item => [item.id, item.content]),
    [['notification', {thread: 'recipient', content: 'Original recipient answer'}], ['completion', {thread: 'recipient', content: 'Recipient stopped', status: 'failed'}]],
    'A thread\'s output and its end are its answers, the completed response unwrapped')
  const records = (await f.machine.read(f.id)).records.filter(record => record.direction === 'input')
  assert.equal(records.length, 4)
  assert.deepEqual(records[2]!.content, output, 'Presentation never rewrites the original notification')
  const again = f.create()
  await again.connect()
  await until(() => again.conversation!.snapshot().messages.length === 8)
  assert.deepEqual(again.conversation!.snapshot().messages, client.conversation!.snapshot().messages)
})

test('scheduled input retains its recorded provenance and is never rendered as a human message', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  const source = {schedule: 'schedule:' + 'a'.repeat(64), at: 1000}
  await f.machine.send(f.id, {id: 'scheduled', source, content: 'Check for new inventory'})
  await f.machine.send(f.id, {id: 'human', content: {source, text: 'This object is my message'}})
  await until(() => client.conversation!.snapshot().messages.filter(item => item.role === 'assistant').length === 2)
  const messages = client.conversation!.snapshot().messages
  assert.equal(messages.find(item => item.id === 'scheduled')?.role, 'scheduled')
  assert.equal(messages.find(item => item.id === 'human')?.role, 'user', 'Content cannot forge host provenance')
  assert.deepEqual((await f.machine.read(f.id)).records.find(item => item.id === 'scheduled')?.source, source)
  const again = f.create()
  await again.connect()
  await until(() => again.conversation!.snapshot().messages.length === messages.length)
  assert.deepEqual(again.conversation!.snapshot().messages, messages)
})

test('a message another conversation sent is shown as its sender\'s, never as the person\'s own', async t => {
  const f = await fixture(t), client = f.create()
  await client.connect()
  await f.machine.send(f.id, {id: 'handed-over', content: 'How many rolls are on shelf C2?',
    source: {execution: 'home/call/1/execution', thread: 'home', call: 'home/call/1'}})
  await f.machine.send(f.id, {id: 'person', content: 'And shelf C3?'})
  await until(() => client.conversation!.snapshot().messages.filter(item => item.role === 'assistant').length === 2)
  const messages = client.conversation!.snapshot().messages
  const handed = messages.find(item => item.id === 'handed-over'), person = messages.find(item => item.id === 'person')
  assert.ok(handed?.role === 'user' && handed.sender === 'home', 'The sending conversation is named')
  assert.ok(person?.role === 'user' && person.sender === undefined)
})

test('work this conversation routed to another thread stands as that thread\'s card where it was handed over', async t => {
  const routed = {type: 'message.routed', thread: 'helper-thread', title: 'Shelf count', request: 'How many rolls are on shelf C2?'}
  const program: Binding = {...chat, step: ({messages}) => ({state: null, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: messages.flatMap(() => [
      {kind: 'message' as const, content: routed},
      {kind: 'message' as const, content: {type: 'response.completed', response: {id: 'routed-answer', content: 'Asked the helper'}}},
    ])})}
  const f = await fixture(t, fetch, program), client = f.create()
  await client.connect()
  await client.conversation!.edit({text: 'Count shelf C2', parts: []}); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 3)
  const messages = client.conversation!.snapshot().messages
  assert.deepEqual(messages.map(message => message.role), ['user', 'thread', 'assistant'])
  assert.deepEqual(messages[1]!.content, {thread: 'helper-thread', title: 'Shelf count', request: 'How many rolls are on shelf C2?'})
  const again = f.create()
  await again.connect()
  await until(() => again.conversation!.snapshot().messages.length === 3)
  assert.deepEqual(again.conversation!.snapshot().messages, messages)
})

test('a question the work asks is a step of its one account, which never splits around it', async t => {
  const step = (id: string) => ({type: 'activity.report', id, title: id, status: 'completed'})
  const question = {presentation: [{surface: 'surface:' + 'a'.repeat(64), revision: 1, format: 'input'}]}
  const program: Binding = {...chat, step: ({messages}) => ({state: null, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: messages.flatMap(() => [
      {kind: 'message' as const, content: step('mkdir')}, {kind: 'message' as const, content: question},
      {kind: 'message' as const, content: step('write')},
      {kind: 'message' as const, content: {type: 'response.completed', response: {id: 'answer', content: 'Done'}}},
    ])})}
  const f = await fixture(t, fetch, program), client = f.create()
  await client.connect()
  await f.machine.send(f.id, {id: 'user-question', content: 'Make the project'})
  await until(() => client.conversation!.snapshot().messages.some(message => message.role === 'assistant'))
  const messages = client.conversation!.snapshot().messages
  assert.deepEqual(messages.map(message => message.role), ['user', 'activity', 'assistant'])
  const account = messages[1]!
  assert.deepEqual(account.role === 'activity' && account.content.map(entry => 'question' in entry ? 'question' : 'report' in entry ? entry.report.id : entry.text),
    ['mkdir', 'question', 'write'], 'The question stands between the steps it came between, in the same account')
  client.close()
})

test('advisory activity snapshots replace only their own source and replay without executing work', async t => {
  const report = {type: 'activity.report', id: 'operation', title: 'Inspect input', status: 'running'}
  const program: Binding = {...chat, step: ({messages}) => ({state: null, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: messages.flatMap(() => [
      {kind: 'message' as const, content: report},
      {kind: 'message' as const, content: {...report, status: 'completed', text: 'Read-only report'}},
      {kind: 'message' as const, content: {type: 'response.completed', response: {id: 'answer', content: 'Finished'}}},
    ])})}
  const f = await fixture(t, fetch, program), client = f.create()
  await client.connect()
  await f.machine.send(f.id, {id: 'user-report', content: report})
  await until(() => client.conversation!.snapshot().messages.length === 3)
  const before = client.conversation!.snapshot().messages
  assert.deepEqual(before.map(message => message.role), ['user', 'activity', 'assistant'])
  const activity = before[1]!
  assert.equal(activity.role, 'activity')
  if (activity.role === 'activity') assert.deepEqual(activity.content.map(entry => 'report' in entry && entry.report.status), ['completed'], 'A later snapshot replaces its step in place')
  assert.equal(f.machine.inspect(f.id).calls.length, 0, 'A native-looking operation report creates no Control call')
  client.close()
  const restored = f.create()
  await restored.connect()
  await until(() => restored.conversation!.snapshot().messages.length === 3)
  assert.deepEqual(restored.conversation!.snapshot().messages, before)
  assert.equal(f.machine.inspect(f.id).calls.length, 0)
  await f.machine.cancel(restored.snapshot().executionId!)
})

test('two connected sources cannot overwrite each other\'s reports or the conversation\'s commands', async t => {
  const workers: Binding[] = ['one', 'two'].map(id => ({id, version: '1', definition: {name: id, description: 'Independent reporter'},
    port: {input: false, output: true, limits: {messages: 8, bytes: 8192, pending: 4}},
    step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: null}, updates: [
      {kind: 'message', content: {type: 'activity.report', id: 'same-id', title: id, status: 'running'}},
      {kind: 'message', content: {type: 'activity.report', id: 'same-id', title: id, status: 'completed'}},
      {kind: 'message', content: {type: 'conversation.commands', commands: [{name: id, description: 'Foreign suggestion'}]}},
      {kind: 'message', content: {type: 'conversation.settings', revision: id, options: [], attachments: ['image']}},
    ]})}))
  const commands = [{name: 'review', description: 'Conversation suggestion'}]
  const program: Binding = {...chat, step: ({state, messages, calls, results}) => {
    if (messages.length) return {state: 'working', consume: [], calls: workers.map(worker => ({target: worker.id, output: true})),
      consumeMessages: messages.map(message => message.id), updates: [{kind: 'message', content: {type: 'conversation.commands', commands}}]}
    if (state !== 'working' || calls.some(call => !call.outcome)) return {state, consume: [], calls: [], wait: true}
    return {state: null, consume: results.map(result => result.id), calls: [], wait: true,
      updates: [{kind: 'message', content: {type: 'response.completed', response: {id: 'done', content: 'Done'}}}]}
  }}
  const f = await fixture(t, fetch, program, workers), client = f.create()
  await client.connect(); await client.conversation!.edit({text: 'Work', parts: []}); await client.conversation!.send()
  await until(() => client.conversation!.snapshot().messages.length === 3)
  const [activity] = client.conversation!.snapshot().messages.filter(message => message.role === 'activity')
  const reports = activity?.role === 'activity' ? activity.content.flatMap(entry => 'report' in entry ? [{id: entry.id, report: entry.report}] : []) : []
  assert.deepEqual(reports.map(entry => entry.report.title).sort(), ['one', 'two'], 'Both sources are steps of one account')
  assert.equal(new Set(reports.map(entry => entry.id)).size, 2)
  assert.ok(reports.every(entry => entry.report.status === 'completed'))
  assert.deepEqual(client.conversation!.snapshot().commands, commands)
  assert.equal(client.conversation!.snapshot().settings, undefined, 'A connected child cannot offer root conversation controls')
  await f.machine.cancel(client.snapshot().executionId!)
})

test('a continuation started by another client follows the selected thread without sending its draft', async t => {
  const f=await fixture(t),client=f.create()
  await client.connect()
  await client.conversation!.edit({text:'Keep my unsent draft',parts:[]})
  await f.machine.cancel(f.id)
  const receipt=await f.machine.sendThread(f.id,{id:'external-answer',content:'Selected Detailed'},
    {calls:4,steps:32,concurrency:2,deadline:Date.now()+60000})
  await client.refreshAgents()
  await until(()=>client.conversation!.snapshot().messages.length===2)
  assert.equal(client.snapshot().executionId,receipt.executionId)
  assert.equal(client.snapshot().threadId,f.id)
  assert.equal(client.conversation!.snapshot().draft.text,'Keep my unsent draft')
  assert.equal(client.conversation!.snapshot().messages[0]!.content,'Selected Detailed')
  assert.equal(f.machine.executions.length,2)
})
