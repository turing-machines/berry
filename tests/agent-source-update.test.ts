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

for (const resetState of [false, true]) for (const instructions of ['Answer directly in the feed.']) {
  test('an explicit model source update preserves History and permissions; resetState=' + resetState + ': ' + instructions, async t => {
    const requests: any[] = [], clock = new SystemClock(), code = new JavaScript()
    const catalog = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
      requests.push(JSON.parse(String(init!.body)))
      return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Remembered NOCTURNE'}}]})
    }, ['openrouter-haiku'])
    let store = new MemoryStore()
    const open = () => compose(store, [...catalog.bindings, {id: 'higgsfield.mcp', version: 'fixture', tool: {
      definition: {name: 'higgsfield.mcp', description: 'Controlled provider.'},
      execute: async () => {throw new Error('The update cannot invoke Higgsfield')},
    }}], 2, {clock, load: compositionLoader(catalog, grants, code, new Map([['place', 'the feed']]))})
    let machine = await open(), host = new Host(machine, {limits, token: 'source-update-owner-token-at-least-32-characters'}, clock)
    await host.listen()
    t.after(async () => {await host.close(); await code.close()})
    let agents = new Agents(machine, {limits}, clock)
    const old = await machine.prepare(source('Legacy instruction: open settings in {{env.place}}.'), [grants[0]!])
    await machine.selectInstallation('assistant', 0, old)
    const id = await agents.start(agents.list()[0]!.id, undefined, 'original')
    const idle = async (count: number) => {
      for (let i = 0; i < 400; i++) {
        if (requests.length >= count && machine.inspect(machine.queries.latest(id)).status === 'idle') return
        await delay(5)
      }
      assert.fail('Conversation did not settle')
    }
    await agents.sendInput(id, {id: 'site', content: 'Remember my site NOCTURNE'}, {...limits, deadline: clock.now() + limits.timeout})
    await idle(1)
    assert.match(requests[0].messages.find((m: any) => m.role === 'system').content, /Legacy instruction/)
    // Selecting a preparation with other grants must not reinstall the old
    // source after the user's explicit update or after reopening the owner.
    const select = async (root: string) => {
      await machine.selectInstallation('assistant', machine.selections.find(item => item.id === 'assistant')!.version, root)
      await agents.applySettings(id)
    }
    const preparation = async () => machine.agentPermissions.read(id)
    await select(await machine.prepare(source('Legacy instruction: open settings in {{env.place}}.'), grants))
    const before = machine.queries.latest(id), history = address(machine.inspect(before).calls)
    const updated = await machine.prepare(source(instructions, 'model', true), grants)
    const defaults = await machine.prepare(source(instructions, 'model', true), [grants[0]!])
    await machine.selectInstallation('assistant', machine.selections.find(item => item.id === 'assistant')!.version, defaults)
    const unselected = await machine.prepare(source('An unselected draft.', 'model', true), grants)
    assert.throws(() => agents.reviewContinuation(id, before, unselected), /Select an available preparation/)
    const stale = agents.reviewContinuation(id, machine.queries.latest(id), defaults)
    await select(await machine.prepare(source(instructions, 'model', true), grants))
    await assert.rejects(() => agents.updateContinuation(id, stale.executionId, defaults, stale.review), /stale|advanced|Select an available preparation/)
    const applied = (await preparation()).applied.root
    assert.equal(machine.installations.find(item => item.root === applied)!.installation.package?.$ref,
      machine.installations.find(item => item.root === old)!.installation.package?.$ref, 'Changing shared permissions preserves the original authored source')
    const updating = machine.queries.latest(id)
    const priorState = machine.inspect(updating).state, priorPorts = address(machine.inspect(updating).ports)
    const review = agents.reviewContinuation(id, updating, updated, resetState)
    const unchangedRevision = machine.revision
    await assert.rejects(() => agents.updateContinuation(id, updating, updated, review.review, !resetState), /review|changed|stale/i)
    assert.equal(machine.revision, unchangedRevision, 'Changing reset intent invalidates its review before effects')
    const next = await agents.updateContinuation(id, updating, updated, review.review, resetState)
    assert.equal(await agents.updateContinuation(id, updating, updated, review.review, resetState), next, 'Lost acknowledgement joins the same update')
    assert.equal(address(machine.inspect(before).calls), history)
    assert.equal(machine.inspect(updating).state, priorState)
    assert.equal(address(machine.inspect(updating).ports), priorPorts)
    assert.equal(machine.inspect(next).resetState, resetState ? true : undefined)
    assert.equal(requests.length, 1, 'Source activation performs no inference')
    assert.equal((await preparation()).desired.root, updated)
    assert.equal(agents.list()[0]!.selection?.preparation, updated)
    await agents.applySelectedSettings()
    assert.equal(machine.queries.latest(id), next)
    assert.deepEqual((await preparation()).desired.installation.permissions, [...grants].sort())
    await host.close()
    store = new MemoryStore(await Array.fromAsync(store.read()))
    machine = await open(); agents = new Agents(machine, {limits}, clock)
    host = new Host(machine, {limits, token: 'source-update-owner-token-at-least-32-characters'}, clock)
    await host.listen()
    assert.equal((await machine.agentPermissions.read(id)).desired.root, updated)
    await agents.sendInput(id, {id: 'connect', content: 'подключи Higgsfield'}, {...limits, deadline: clock.now() + limits.timeout})
    await idle(2)
    const request = requests[1], prompt = request.messages.find((m: any) => m.role === 'system').content
    assert.match(prompt, /Answer directly in the feed/)
    assert.doesNotMatch(prompt, /Legacy instruction/)
    if (resetState) assert.doesNotMatch(JSON.stringify(request.messages), /NOCTURNE/)
    else assert.match(JSON.stringify(request.messages), /Remember my site NOCTURNE/)
    await machine.selectInstallation('assistant', machine.selections.find(item => item.id === 'assistant')!.version,
      await machine.prepare(source(instructions, 'model', true), [grants[0]!]))
    await agents.applySettings(id)
    assert.deepEqual((await machine.agentPermissions.read(id)).desired.installation.permissions, [grants[0]!])
    assert.equal(requests.length, 2, 'Selecting other grants after a source update remains passive')
    const execution = machine.queries.latest(id)
    const incompatible = await machine.prepare(source('export default async () => null', 'code'), [grants[0]!])
    await machine.selectInstallation('assistant', machine.selections.find(item => item.id === 'assistant')!.version, incompatible)
    assert.throws(() => agents.reviewContinuation(id, execution, incompatible), /same code only/)
  })
}

test('fresh code source handoff reviews replacement input and never replays accepted effects', async t => {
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
description: Keep one conversation while explicitly updating its code.
language: javascript
conversation: true
tools: [record]
port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
---
export default async function(input, tools, context) {
  // ${revision}
  await tools.record({marker: input?.marker || 'original'});
  for (;;) {
    const message = await context.receive();
    context.emit({type: 'response.completed', response: {id: message.id, content: input?.marker || 'original'}});
  }
}`}], 'main', [], ['record']), {name: 'test/fresh-code', version: '1'},
  {main: {entry: 'main', title: 'Fresh code', description: 'Preserve its original instance and evidence'}})
  const before = await machine.prepare(bundle('before'), ['record'])
  await machine.selectInstallation('fresh-code', 0, before)
  const agents = new Agents(machine, {limits}, clock)
  const instance = await agents.start(agents.list()[0]!.id, undefined, 'original')
  const idle = async (count: number) => {
    for (let i=0; i<400; i++) {
      if (effects.length===count && machine.inspect(machine.queries.latest(instance)).status==='idle') return
      await delay(5)
    }
    assert.fail('Code handoff did not reach input wait')
  }
  await idle(1)
  const original = machine.inspect(instance), after = await machine.prepare(bundle('after'), ['record'])
  await machine.selectInstallation('fresh-code', machine.selections[0]!.version, after)
  assert.throws(() => agents.reviewContinuation(instance, instance, after), /same code only/)
  assert.throws(() => agents.reviewContinuation(instance, instance, after, false, {marker: 'new'}), /explicitly fresh/)
  const review = agents.reviewContinuation(instance, instance, after, true, {marker: 'new'})
  await assert.rejects(agents.updateContinuation(instance, instance, after, review.review, true, {marker: 'other'}), /review/i)
  const next = await agents.updateContinuation(instance, instance, after, review.review, true, {marker: 'new'})
  assert.equal(await agents.updateContinuation(instance, instance, after, review.review, true, {marker: 'new'}), next)
  assert.deepEqual(effects, ['original'], 'Source selection itself admits no new effect')
  assert.deepEqual(await machine.value(machine.inspect(next).input!), {marker: 'new'})
  await agents.sendInput(instance, {id: 'after-update', content: 'Continue'}, {...limits, deadline: clock.now()+limits.timeout})
  await idle(2)
  assert.deepEqual(effects, ['original', 'new'])
  assert.deepEqual(machine.inspect(instance).calls, original.calls)
  assert.equal(machine.queries.first(next), instance)
})
