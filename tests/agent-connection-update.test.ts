import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {models} from '../composition/models.ts'
import {instanceTools} from '../composition/instance.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {reference} from '../machine/memory/memory.ts'
import {address} from '../machine/memory/value.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {offeredTools} from './fixtures/model-calls.ts'

const limits = {calls: 32, steps: 64, concurrency: 2, timeout: 30000}
const permissions = ['openrouter-haiku', 'echo', "machine.instance.read"]
const bytes = (version = '1') => packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Remember the conversation and inspect its current connections.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
tools: [echo, machine.instance.read]
---
Use the requested tools and retain the user's details.`}], 'main', [], ['echo', "machine.instance.read"]),
{name: 'test/connection-update', version}, {assistant: {title: 'Assistant', description: 'Connection update witness.', entry: 'main'}})

test('reviewed public connection updates retain Home, transcript and original grants across restart without dispatch', async t => {
  const requests: any[] = [], effects: string[] = [], clock = new SystemClock(), code = new JavaScript()
  let store = new MemoryStore(), running: ReturnType<Awaited<ReturnType<typeof compose>>['run']> | undefined
  const catalog = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const request = JSON.parse(init!.body as string); requests.push(request)
    const message = requests.length === 1 ? {role: 'assistant', content: 'Remembered Cedar'}
      : request.messages.at(-2)?.role === 'tool' || request.messages.at(-1)?.role === 'tool' ? {role: 'assistant', content: 'Still Cedar'}
      : {role: 'assistant', content: null, tool_calls: [{id: 'context', type: 'function', function: {name: offeredTools(request.tools.map((item: any) => item.function.name)).name('machine.instance.read'), arguments: '{}'}},
        {id: 'echo', type: 'function', function: {name: 'echo', arguments: '{}'}}]}
    return Response.json({choices: [{finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message}]})
  }, ['openrouter-haiku'])
  const open = (revision: string) => compose(store, machine => [...catalog.bindings, ...instanceTools(machine),
    {id: 'echo', version: revision, tool: {definition: {name: 'echo', description: 'Read this connection.', input: {type: 'object', properties: {}, additionalProperties: false}},
      execute: async () => {effects.push(revision); return {isError: false, content: revision}}}}], 2,
  {clock, load: compositionLoader(catalog, permissions, code)})
  let machine = await open('unconfigured')
  t.after(async () => {await machine.close(); await running?.catch(() => {}); await code.close()})
  const first = await machine.prepare(bytes(), permissions)
  let selection = await machine.selectInstallation('assistant', 0, first)
  let agents = new Agents(machine, {limits, entrySelection: {id: 'assistant'}, startup: true}, clock)
  const id = await agents.start(agents.list()[0]!.id, undefined, 'home')
  const pump = async (expected: number) => {
    running = machine.run(machine.queries.latest(id))
    for (let i = 0; i < 200; i++) {
      const latest = machine.queries.latest(id)
      if (requests.length >= expected && machine.inspect(latest).waitingInput) return
      await delay(5)
    }
    assert.fail('Conversation did not reach its input boundary')
  }
  await machine.send(id, {id: 'original', content: 'Remember Cedar'})
  await pump(1); await machine.cancel(id); await running
  const original = machine.inspect(id), originalHash = address(original)
  await machine.state!.set('instance-test', 'saved', 0, {note: 'Retained user data'})
  store = new MemoryStore(await Array.fromAsync(store.read()))
  await machine.close(); machine = await open('configured')
  const options = {limits, executionId: id, entrySelection: {id: 'assistant'}, startup: true as const}
  agents = new Agents(machine, options, clock)
  assert.equal(agents.instance(id).available, false)
  await assert.rejects(async () => agents.resume(id), /continuation|unavailable/)
  const second = await machine.prepare(bytes(), permissions)
  selection = await machine.selectInstallation('assistant', selection.version, second)
  let review = agents.reviewContinuation(id, id, second)
  assert.equal(review.update.activation, 'continuation')
  await assert.rejects(() => agents.updateContinuation(id, id, second, 'stale'), /stale/)
  const other = await machine.selectInstallation('other', 0, second)
  await assert.rejects(() => agents.updateContinuation(id, id, second, review.review), /stale/)
  await machine.selectInstallation('other', other.version, null)
  review = agents.reviewContinuation(id, id, second)
  assert.equal(machine.queries.latest(id), id)
  const host = new Host(machine, {...options, token: 'connection-witness-owner-token-at-least-32-characters'}, clock)
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token: 'connection-witness-owner-token-at-least-32-characters'}, fetch)
  const signal = AbortSignal.timeout(15000)
  const next = await api.applyConversationUpdate(await api.reviewConversationUpdate(id, id, second, signal), signal)
  assert.equal(await api.applyConversationUpdate(review, signal), next, 'A lost acknowledgement returns the same successor')
  assert.equal(address(machine.inspect(id)), originalHash, 'Original execution and diagnostic bytes remain unchanged')
  assert.deepEqual(machine.inspect(next).origin, {preparation: reference(second), agent: 'assistant', selection: 'assistant'})
  assert.equal(agents.home!.instanceId, id)
  assert.equal(agents.instance(id).available, true)
  await delay(30); assert.equal(requests.length, 1); assert.deepEqual(effects, [])
  assert.deepEqual((await machine.state!.get('instance-test', 'saved')).value, {note: 'Retained user data'})
  store = new MemoryStore(await Array.fromAsync(store.read()))
  await host.close(); machine = await open('configured'); agents = new Agents(machine, options, clock)
  assert.equal(agents.instance(id).executionId, next)
  assert.equal(agents.instance(id).available, true)
  await machine.send(next, {id: 'followup', content: 'Read both tools and recall our name.'})
  await pump(3)
  assert.match(JSON.stringify(requests[1].messages), /Remember Cedar/)
  assert.match(JSON.stringify(requests[1].messages), /Remembered Cedar/)
  assert.match(JSON.stringify(requests[2].messages), new RegExp(second))
  assert.deepEqual(effects, ['configured'])
  await machine.cancel(next); await running
  const resumed = await agents.resume(next)
  assert.equal(agents.instance(id).executionId, resumed)
  assert.equal(agents.instance(id).available, true, 'Ordinary continuations inherit the reviewed provenance')
  assert.equal(machine.executionOrigin(resumed) && address(machine.executionOrigin(resumed)), address(machine.inspect(next).origin))
  assert.equal(agents.reviewContinuation(id, resumed, second).preparation, second, 'An idle continuation needs no artificial stop')
  await machine.cancel(resumed)
  const changed = await machine.prepare(bytes('2'), permissions)
  selection = await machine.selectInstallation('assistant', selection.version, changed)
  assert.throws(() => agents.reviewContinuation(id, resumed, changed), /same package identity/)
  await machine.selectInstallation('assistant', selection.version, null)
  assert.throws(() => agents.reviewContinuation(id, resumed, second), /Select an available/)
})
