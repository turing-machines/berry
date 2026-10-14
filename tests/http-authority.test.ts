import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Hosting} from '../composition/hosting.ts'
import {HttpServiceDriver} from '../composition/http-service.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {SystemClock} from '../adapters/clock/system.ts'

for (const permitted of [false, true]) test(`HTTP publication binds every exported operation to its creator's admitted authority: permitted=${permitted}`, async t => {
  const clock = new SystemClock(), code = new JavaScript()
  let store = new MemoryStore(), hosting!: Hosting, effects = 0
  const open = () => compose(store, machine => {
    hosting = new Hosting(machine, clock, [new HttpServiceDriver(machine, clock)])
    return [...hosting.bindings,
      {id: 'caller', version: '1', definition: {name: 'caller', description: 'Publish an existing program'},
        step: ({input, calls, results}) => calls.length
          ? {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
          : {state: null, consume: [], calls: [{target: "machine.service.serve", args: input!}]}},
      {id: 'effect', version: '1', tool: {definition: {name: 'effect', description: 'Count an external operation'},
        execute: async () => ({isError: false, content: ++effects})}},
    ]
  }, 2, {clock, load: compositionLoader(new ModelCatalog([]), ['effect'], code)})
  let machine = await open()
  t.after(async () => {await hosting.close(); await machine.close(); await code.close()})
  const root = await machine.prepare(buildComposition([{path: 'work.md', content:
    '---\nname: work\ndescription: Privileged public operation\nlanguage: javascript\ntools: [effect]\n---\nexport default (input, tools) => tools.effect(input)'}], 'work', [], ['effect'], [], [
      {uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from('<!doctype html><title>Authority</title>').toString('base64')},
    ]), ['effect'])
  const id = await machine.start('caller', {name: 'Published work', root, index: 'file:///index.html'},
    ["machine.service.serve", ...(permitted ? ['effect'] : [])], {calls: 4, steps: 8, concurrency: 2, deadline: clock.now() + 10000})
  const result = await machine.run(id)
  if (!permitted) {
    assert.equal(result.status, 'failed', 'Knowing an exact prepared root and having serve must not grant its exported effects')
    assert.match(JSON.stringify(result.content), /exceeds caller resource grants: effect/)
    assert.deepEqual(await hosting.services.list(), [], 'Refusal precedes listener and service-intent admission')
    assert.equal(effects, 0)
    return
  }
  assert.equal(result.status, 'completed', JSON.stringify(result))
  const original = machine.inspect(id)
  const request = async () => {
    const services = await hosting.services.list() as {id: string}[]
    assert.equal(services.length, 1)
    const observation = await hosting.services.read(services[0]!.id) as {url: string}
    const response = await fetch(observation.url + 'api/calls/work', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({requestId: 'one', input: {value: 1}})})
    assert.equal(response.status, 202, JSON.stringify(await response.clone().json()))
    const receipt = await response.json() as {executionId: string}
    assert.equal((await machine.run(receipt.executionId)).status, 'completed')
    return receipt
  }
  const receipt = await request()
  assert.equal(effects, 1)
  await hosting.close(); await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read())); machine = await open()
  await hosting.services.open()
  assert.equal(effects, 1, 'Restoring the listener cannot execute the program')
  assert.deepEqual(await request(), receipt, 'An original HTTP request keeps its original invocation after restart')
  assert.equal(effects, 1)
  assert.deepEqual(machine.inspect(id), original)
})
