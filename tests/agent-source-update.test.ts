import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {models} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {address} from '../machine/memory/value.ts'
import {Host} from '../composition/host.ts'

const limits = {calls: 32, steps: 64, concurrency: 2, timeout: 30000}
const grants = ['openrouter-haiku', 'higgsfield.mcp']
const source = (instructions: string, implementation = 'model', welcome = false) => packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Keep the conversation and use explicitly granted tools.
${implementation === 'model' ? 'model: {select: {operation: generation}}' : 'language: javascript'}
conversation: true
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
tools: []
---
${instructions}`}], 'main'), {name: 'test/source-update', version: '1', ...(welcome ? {description: 'A later release describes the package.'} : {})},
{assistant: {title: 'Assistant', description: welcome ? 'A later release describes the conversation.' : 'Retained conversation.', entry: 'main',
  ...(welcome ? {welcome: {text: 'What would you like to work on?', suggestions: ['Help me plan my day']}} : {})}})

test('a reviewed resource update continues ordinary code agents without changing their source or replaying effects', async t => {
  const clock = new SystemClock(), code = new JavaScript(), effects: string[] = []
  const catalog = models([], {}, async () => {throw Error('Resource updates do not invoke models')})
  let store = new MemoryStore(), version = 'before'
  const open = () => {
    const selected = version
    return compose(store, [{id: 'echo', version: selected, tool: {
      definition: {name: 'echo', description: 'Return one controlled result', input: {type: 'string'}},
      execute: async input => {effects.push(selected + ':' + input); return {isError: false, content: selected + ':' + input}},
    }}], 1, {clock, load: compositionLoader(catalog, ['echo'], code)})
  }
  let machine = await open(), host = new Host(machine, {limits, token: 'ordinary-resource-update-token-123456'}, clock)
  await host.listen()
  t.after(async () => {await host.close(); await code.close()})
  const bundle = packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Keep the same ordinary conversation through a resource update.
language: javascript
conversation: true
tools: [echo]
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
---
export default async function(input, tools, context) {
  for (;;) {
    const message = await context.receive();
    const result = await tools.echo(message.content);
    context.emit({type:'response.completed', response:{id:message.id,content:result}});
  }
}`}], 'main', [], ['echo']), {name: 'test/resource-update', version: '1'},
  {main: {entry: 'main', title: 'Resource update', description: 'Keep its original work'}})
  const root = await machine.prepare(bundle, ['echo'])
  await machine.selectInstallation('ordinary', 0, root)
  let agents = new Agents(machine, {limits}, clock)
  const entry = agents.list()[0]!.id, first = await agents.start(entry, undefined, 'first'), second = await agents.start(entry, undefined, 'second')
  const send = async (id: string, text: string, expected: number) => {
    await agents.sendInput(id, {id: text, content: text}, {...limits, deadline: clock.now() + limits.timeout})
    for (let i = 0; i < 600; i++) {
      if (effects.length === expected && machine.inspect(machine.queries.latest(id)).waitingInput) return
      await delay(5)
    }
    const current = machine.inspect(machine.queries.latest(id))
    assert.fail(JSON.stringify({message: 'Ordinary agent did not finish the expected input', effects, outcome: current.outcome,
      calls: current.calls.map(call => ({target: call.target?.id, outcome: call.outcome})), history: (await agents.history(id)).records}))
  }
  await send(first, 'one', 1); await send(second, 'two', 2)
  const original = await Promise.all([first, second].map(id => agents.history(id)))
  await host.close(); store = new MemoryStore(await Array.fromAsync(store.read())); version = 'after'
  machine = await open(); agents = new Agents(machine, {limits}, clock)
  const updated = await machine.prepare(bundle, ['echo'])
  await machine.selectInstallation('ordinary', machine.selections[0]!.version, updated)
  host = new Host(machine, {limits, token: 'ordinary-resource-update-token-123456'}, clock)
  await host.listen()
  for (let i = 0; i < 600 && [first, second].some(id => !agents.instance(id).available); i++) await delay(5)
  for (const id of [first, second]) assert.equal(agents.instance(id).available, true)
  assert.deepEqual(effects, ['before:one', 'before:two'], 'Applying a resource cannot replay a completed effect')
  await send(first, 'three', 3); await send(second, 'four', 4)
  assert.deepEqual(effects, ['before:one', 'before:two', 'after:three', 'after:four'])
  for (const [i, id] of [first, second].entries()) {
    assert.deepEqual((await agents.history(id)).records.slice(0, original[i]!.records.length), original[i]!.records)
    assert.equal(machine.queries.first(machine.queries.latest(id)), id)
  }
})

test('a conversation follows its agent through new sources and grants with its History, and its context where the program accepts it', async t => {
  const requests: any[] = [], clock = new SystemClock(), code = new JavaScript(), instructions = 'Answer directly in the feed.'
  const catalog = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    requests.push(JSON.parse(String(init!.body)))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Remembered NOCTURNE'}}]})
  }, ['openrouter-haiku'])
  let store = new MemoryStore()
  const open = () => compose(store, [...catalog.bindings, {id: 'higgsfield.mcp', version: 'fixture', tool: {
    definition: {name: 'higgsfield.mcp', description: 'Controlled provider.'},
    execute: async () => {throw new Error('Following cannot invoke Higgsfield')},
  }}], 2, {clock, load: compositionLoader(catalog, grants, code, new Map([['place', 'the feed']]))})
  let machine = await open(), host = new Host(machine, {limits, token: 'source-update-owner-token-at-least-32-characters'}, clock)
  await host.listen()
  t.after(async () => {await host.close(); await code.close()})
  let agents = new Agents(machine, {limits}, clock)
  await machine.selectInstallation('assistant', 0, await machine.prepare(source('Legacy instruction: open settings in {{env.place}}.'), [grants[0]!]))
  const id = await agents.start(agents.list()[0]!.id, undefined, 'original')
  const idle = async (count: number) => {
    for (let i = 0; i < 400; i++) {
      if (requests.length >= count && machine.inspect(machine.queries.latest(id)).status === 'idle') return
      await delay(5)
    }
    assert.fail('Conversation did not settle')
  }
  const select = async (root: string) => {
    await machine.selectInstallation('assistant', machine.selections.find(item => item.id === 'assistant')!.version, root)
    await agents.followSelections()
  }
  await agents.sendInput(id, {id: 'site', content: 'Remember my site NOCTURNE'}, {...limits, deadline: clock.now() + limits.timeout})
  await idle(1)
  assert.match(requests[0].messages.find((m: any) => m.role === 'system').content, /Legacy instruction/)
  const before = machine.queries.latest(id), calls = address(machine.inspect(before).calls)
  const state = machine.inspect(before).state, ports = address(machine.inspect(before).ports)
  const updated = await machine.prepare(source(instructions, 'model', true), grants)
  await select(updated)
  const next = machine.queries.latest(id)
  assert.notEqual(next, before, 'A new release reaches the open conversation by itself')
  assert.equal(address(machine.inspect(before).calls), calls)
  assert.equal(machine.inspect(before).state, state)
  assert.equal(address(machine.inspect(before).ports), ports)
  assert.equal(machine.inspect(next).resetState, undefined, 'A model conversation carries its context')
  assert.deepEqual([...machine.inspect(next).permissions].sort(), [...grants].sort())
  assert.equal(requests.length, 1, 'Following performs no inference')
  await agents.followSelections()
  assert.equal(machine.queries.latest(id), next, 'A conversation already on its agent stays where it is')
  await host.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open(); agents = new Agents(machine, {limits}, clock)
  host = new Host(machine, {limits, token: 'source-update-owner-token-at-least-32-characters'}, clock)
  await host.listen()
  assert.equal(agents.instance(id).available, true)
  await agents.sendInput(id, {id: 'connect', content: 'подключи Higgsfield'}, {...limits, deadline: clock.now() + limits.timeout})
  await idle(2)
  const prompt = requests[1].messages.find((m: any) => m.role === 'system').content
  assert.match(prompt, /Answer directly in the feed/)
  assert.doesNotMatch(prompt, /Legacy instruction/)
  assert.match(JSON.stringify(requests[1].messages), /Remember my site NOCTURNE/)
  await select(await machine.prepare(source(instructions, 'model', true), [grants[0]!]))
  assert.deepEqual(machine.inspect(machine.queries.latest(id)).permissions, [grants[0]!], 'A narrower grant applies at the idle boundary')
  const history = (await agents.history(id)).records
  await select(await machine.prepare(source(`export default async function(input, tools, context) {
  for (;;) {const message = await context.receive(); context.emit({type: 'response.completed', response: {id: message.id, content: 'code'}})}
}`, 'code'), [grants[0]!]))
  const coded = machine.queries.latest(id)
  assert.equal(machine.inspect(coded).resetState, true, 'A program that cannot accept the context starts its state again')
  assert.deepEqual((await agents.history(id)).records.slice(0, history.length), history, 'The conversation keeps its History')
  assert.equal(requests.length, 2, 'Following never infers')
})

test('a code conversation follows a new code release with fresh state and never replays accepted effects', async t => {
  const clock = new SystemClock(), code = new JavaScript(), effects: string[] = []
  const catalog = models([], {}, async () => {throw Error('No inference in a code handoff')})
  const machine = await compose(new MemoryStore(), [{id: 'record', version: '1', tool: {
    definition: {name: 'record', description: 'Count admitted effects', input: {type: 'object'}, output: {}},
    execute: async input => {effects.push((input as {marker: string}).marker); return {isError: false, content: null}},
  }}], 1, {clock, load: compositionLoader(catalog, ['record'], code)})
  const host = new Host(machine, {limits, token: 'fresh-code-owner-token-at-least-32-characters'}, clock)
  await host.listen()
  t.after(async () => {await host.close(); await code.close()})
  const bundle = (revision: string) => packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Keep one conversation while its code changes.
language: javascript
conversation: true
tools: [record]
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
---
export default async function(input, tools, context) {
  await tools.record({marker: '${revision}'});
  for (;;) {
    const message = await context.receive();
    context.emit({type: 'response.completed', response: {id: message.id, content: '${revision}'}});
  }
}`}], 'main', [], ['record']), {name: 'test/fresh-code', version: '1'},
  {main: {entry: 'main', title: 'Fresh code', description: 'Preserve its original instance and evidence'}})
  await machine.selectInstallation('fresh-code', 0, await machine.prepare(bundle('before'), ['record']))
  const agents = new Agents(machine, {limits}, clock)
  const instance = await agents.start(agents.list()[0]!.id, undefined, 'original')
  const idle = async (count: number) => {
    for (let i=0; i<400; i++) {
      if (effects.length===count && machine.inspect(machine.queries.latest(instance)).status==='idle') return
      await delay(5)
    }
    const latest = machine.inspect(machine.queries.latest(instance))
    assert.fail('Code handoff did not reach input wait: ' + JSON.stringify({effects, status: latest.status, outcome: latest.outcome && await machine.outcome(latest.outcome)}))
  }
  await idle(1)
  const original = machine.inspect(instance)
  await machine.selectInstallation('fresh-code', machine.selections[0]!.version, await machine.prepare(bundle('after'), ['record']))
  await agents.followSelections()
  const next = machine.queries.latest(instance)
  assert.notEqual(next, instance)
  assert.equal(machine.inspect(next).resetState, true)
  assert.deepEqual(effects, ['before'], 'Following itself admits no effect')
  await agents.sendInput(instance, {id: 'after-update', content: 'Continue'}, {...limits, deadline: clock.now()+limits.timeout})
  await idle(2)
  assert.deepEqual(effects, ['before', 'after'], 'The new program starts once; the accepted effect is not replayed')
  for (let i = 0; i < 400 && !(await agents.history(instance)).records.some(record => record.direction === 'output' && JSON.stringify(record.content).includes('after')); i++) await delay(5)
  assert.ok((await agents.history(instance)).records.some(record => record.direction === 'output' && JSON.stringify(record.content).includes('after')))
  assert.deepEqual(machine.inspect(instance).calls, original.calls)
  assert.equal(machine.queries.first(next), instance)
})
