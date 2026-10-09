import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Agents} from '../machine/agents.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import {parseSource} from '../native/parse.ts'
import {supportsNativeFormat} from '../native/format.ts'
import {address} from '../machine/memory/value.ts'

const port = 'port: {input: true, output: true, limits: {messages: 32, bytes: 32768, pending: 4}}'
const source = `---
name: main
description: Respond through a declared tool without inference.
language: javascript
conversation: true
${port}
tools: [echo]
---
export default async (_, tools, context) => {
  for (;;) {
    const message = await context.receive();
    try {
      const result = await tools.echo(message.content);
      context.emit({type: 'response.completed', response: {id: message.id, content: result}});
    } catch (error) {
      context.emit({type: 'response.completed', response: {id: message.id, content: 'Original call interrupted'}});
    }
  }
}`

test('code conversation is explicit and requires duplex ports', () => {
  assert.equal((parseSource(source) as {conversation?: true}).conversation, true)
  assert.equal((parseSource(source.replace('conversation: true\n', '')) as {conversation?: true}).conversation, undefined)
  for (const invalid of [source.replace(port, ''), source.replace('input: true', 'input: false'),
    source.replace('output: true', 'output: false'), source.replace('conversation: true', 'conversation: false')])
    assert.throws(() => parseSource(invalid), /Conversation/)
})

test('the additive code declaration preserves the exact predecessor native guidance', () => {
  const predecessor = readFileSync(new URL('./fixtures/native-format-before-catalog.txt', import.meta.url), 'utf8').replace(', funding.', '.').replace(/(- code: [^\n]*), conversation, next/, '$1, next')
    .replace('generation or code with both ports', 'generation and both ports')
    .replace(/A code conversation can continue[\s\S]*?Prior results confer no new grants\.\n/, '')
  assert.equal(address(predecessor), 'sha256:ac331be204b29cf88acbdd741bc89059b5cb80ff86a3ba15d438b43400daf87f')
  assert.equal(supportsNativeFormat(predecessor), true)
  assert.equal(supportsNativeFormat(predecessor + '\n'), false)
  assert.equal(supportsNativeFormat(predecessor.replace('No fetch', 'Use fetch')), false)
})

test('a deterministic conversation uses ordinary Agents, frozen tools, ports and restart without replaying effects', async t => {
  const code = new JavaScript(), clock = new SystemClock(), effects: unknown[] = [], runs: Promise<unknown>[] = []
  let store = new MemoryStore()
  const open = () => compose(store, [{id: 'echo', version: '1', tool: {
    definition: {name: 'echo', description: 'Return the original input.'},
    execute: async (args: unknown, call) => {
      effects.push(args)
      if (args === 'Slow') await delay(30000, undefined, {signal: call.signal})
      return {isError: false, content: 'Reply: ' + args}
    },
  }}], 1, {clock, load: compositionLoader(new ModelCatalog([]), ['echo'], code)})
  let machine = await open()
  const limits = {calls: 8, steps: 32, concurrency: 1, timeout: 30000}
  let agents = new Agents(machine, {limits}, clock)
  t.after(async () => {await machine.close(); await Promise.allSettled(runs); await code.close()})
  const bundle = packageBundle(buildComposition([{path: 'main.md', content: source}], 'main', [], ['echo']),
    {name: 'test/code-conversation', version: '1'}, {companion: {title: 'Companion', description: 'A deterministic conversation.', entry: 'main'}})
  const prepared = await machine.prepare(bundle, ['echo'])
  await machine.selectInstallation('companion', 0, prepared)
  const agent = agents.list()[0]!
  assert.equal(agent.conversation, true)
  const id = await agents.open(agent.id)
  assert.equal(await agents.open(agent.id), id)
  const wait = async (expected: number) => {
    const current = machine.queries.latest(id)
    for (let n = 0; n < 300; n++) {
      const view = machine.inspect(current)
      if (view.waitingInput && view.calls.length === expected && view.calls.every(call => call.outcome)) return
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      await delay(5)
    }
    assert.fail('Conversation did not reach its ordinary input wait')
  }
  runs.push(machine.run(id).catch(error => {if (machine.available) throw error}))
  await wait(0)
  assert.deepEqual(effects, [])
  await machine.send(id, {id: 'one', content: 'First'})
  await wait(1)
  const output = (await machine.read(id)).records.filter(item => item.direction === 'output')
  assert.equal(output.length, 1)
  assert.deepEqual(output[0]!.content, {type: 'response.completed', response: {id: 'one', content: 'Reply: First'}})
  await machine.close(); await Promise.allSettled(runs)
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open(); agents = new Agents(machine, {limits}, clock)
  assert.equal(await agents.open(agent.id), id)
  runs.push(machine.run(id).catch(error => {if (machine.available) throw error}))
  await machine.send(id, {id: 'one', content: 'First'})
  await wait(1)
  assert.deepEqual(effects, ['First'])
  await machine.send(id, {id: 'two', content: 'Second'})
  await wait(2)
  assert.deepEqual(effects, ['First', 'Second'])
  assert.deepEqual(machine.inspect(id).permissions, ['echo'])
  assert.equal((await agents.instances()).items.length, 1)
  assert.equal((await machine.read(id)).records.filter(item => item.direction === 'output').length, 2)
  await machine.cancel(id)
  await Promise.allSettled(runs)
  const continuation = await agents.resume(id)
  runs.push(machine.run(continuation).catch(error => {if (machine.available) throw error}))
  await machine.send(continuation, {id: 'three', content: 'Third'})
  await wait(1)
  assert.deepEqual(effects, ['First', 'Second', 'Third'])
  assert.equal((await agents.instances()).items.length, 1)
  assert.equal(machine.queries.first(continuation), id)
  await machine.send(continuation, {id: 'slow', content: 'Slow'})
  for (let n = 0; n < 300 && !effects.some(value => value === 'Slow'); n++) await delay(5)
  assert.equal(effects.some(value => value === 'Slow'), true)
  const interrupted = machine.inspect(continuation).calls.at(-1)!.id
  await machine.cancel(continuation); await Promise.allSettled(runs)
  const resumed = await agents.resume(continuation)
  assert.deepEqual(effects, ['First', 'Second', 'Third', 'Slow'], 'Resumption alone starts no work')
  runs.push(machine.run(resumed).catch(error => {if (machine.available) throw error}))
  await machine.send(resumed, {id: 'after-stop', content: 'After stop'})
  await wait(1)
  assert.deepEqual(effects, ['First', 'Second', 'Third', 'Slow', 'After stop'], 'The interrupted dispatch is never repeated')
  assert.equal(machine.inspect(continuation).calls.find(call => call.id === interrupted)!.outcome?.status, 'cancelled')
  assert.equal(machine.inspect(resumed).calls.length, 1, 'Historical calls are operands, not new call receipts')
})
