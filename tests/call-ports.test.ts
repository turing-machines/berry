import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {buildComposition} from '../native/build.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'

const port = {input: true, output: true, limits: {messages: 32, bytes: 65536, pending: 4}}
const permissions = ['device', "machine.call.read", "machine.call.send"]

test('own-call cancellation excludes siblings and retains late effects without replacing its outcome', async t => {
  const runtime = new JavaScript(), clock = new SystemClock(), store = new MemoryStore()
  const grants = ['work', "machine.call.cancel"]
  const released = Promise.withResolvers<void>()
  let aborted = false
  const machine = await compose(store, owner => [
    ...new Communication(owner, clock, grants).bindings,
    {id: 'work', version: '1', tool: {definition: {name: 'work', description: 'Controlled uncertain external effect'},
      async execute(_input, call) {
        call.signal.addEventListener('abort', () => {aborted = true; released.resolve()}, {once: true})
        await released.promise
        return {isError: false, content: {externalEffect: 'observed-after-cancellation'}}
      }}},
  ], 3, {clock, load: compositionLoader(new ModelCatalog([]), grants, runtime)})
  t.after(async () => {released.resolve(); await machine.close(); await runtime.close()})
  const root = await machine.prepare(buildComposition([{path: 'cancel.md', content: `---
name: cancel
description: Cancel one admitted effect, preserving uncertainty.
language: javascript
tools:
  - work: {async: true}
  - machine.call.cancel
  - sibling
---
export default async function(input, tools, context) {
  const work = tools.work({});
  const receipt = await context.receipt(work);
  let denied = false;
  try { await tools.sibling({call:receipt.callId}); } catch (error) { denied = true; }
  const first = await tools["machine.call.cancel"]({call:receipt.callId});
  const second = await tools["machine.call.cancel"]({call:receipt.callId});
  try { await work; } catch (error) {}
  return {first,second,denied};
}`}, {path: 'sibling.md', content: `---
name: sibling
description: Attempt to cancel a parent's own call.
language: javascript
tools: [machine.call.cancel]
---
export default function(input, tools) { return tools["machine.call.cancel"](input); }
`}], 'cancel', [], grants), grants)
  const id = await machine.invoke(root, 'cancel', {}, {calls: 16, steps: 64, concurrency: 3, deadline: Date.now() + 5000})
  const result = await machine.run(id)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  const value = result.content as any
  assert.equal(value.denied, true)
  assert.equal(value.first.outcome.status, 'cancelled')
  assert.deepEqual(value.second, value.first)
  assert.equal(aborted, true)
  const call = machine.inspect(id).calls.find(call => call.target?.id === 'work')!
  assert.equal(call.outcome!.status, 'cancelled')
  const records = (await Array.fromAsync(store.read())).map(record => JSON.parse(record))
  assert.equal(records.flatMap(record => record.commit.events).filter((event: any) => event.type === 'call.observed' && event.callId === call.id).length, 1)
  assert.match(JSON.stringify(records), /observed-after-cancellation/)
})

const source = `---
name: interact
description: Use one independent non-audio interactive resource through its admitted call.
language: javascript
tools:
  - device:
      async: true
  - machine.call.read
  - machine.call.send
  - intruder
---
export default async function(input, tools, context) {
  if (input.foreign) return tools[input.operation]({call:input.foreign, content:'forged'});
  const work = tools.device({quiet:input.quiet === true});
  const receipt = await context.receipt(work);
  const first = await tools["machine.call.read"]({call:receipt.callId, limit:1, wait:input.quiet ? 20 : 1000});
  const sent = await tools["machine.call.send"]({call:receipt.callId, content:{release:true}});
  const result = await work;
  if (input.sibling) return tools.intruder({foreign:receipt.callId, operation:input.sibling});
  const final = await tools["machine.call.read"]({call:receipt.callId, after:first.cursor, limit:8});
  return {receipt, first, sent, result, final};
}`

test('call IO handles independent Tool/program ports, denies foreign ownership and reconciles one send', async t => {
  for (const kind of ['tool', 'program']) await t.test(kind, async t => {
    const runtime = new JavaScript(), clock = new SystemClock(), store = new MemoryStore()
    let communication: Communication, dispatches = 0
    const definition = {name: 'device', description: 'Independent non-audio resource'}
    const device: Binding = {id: 'device', version: '1', port, tool: {definition,
      async execute(input, call) {
        dispatches++
        if (!(input as {quiet: boolean}).quiet) await call.port!.emit({id: 'original', kind: 'message', content: {counter: 1, bytes: 'AQIDBA=='}})
        const message = await call.port!.receive()
        assert.deepEqual(message.content, {release: true})
        return {isError: false, content: {released: true}}
      },
    }}
    const grants = kind === 'tool' ? permissions : permissions.filter(name => name !== 'device')
    const extra = [{path: 'intruder.md', content: `---
name: intruder
description: Attempt to access a sibling's Port inside the same root invocation.
language: javascript
tools:
  - machine.call.read
  - machine.call.send
---
export default function(input, tools) {
  return input.operation === 'machine.call.read' ? tools["machine.call.read"]({call:input.foreign}) : tools["machine.call.send"]({call:input.foreign,content:{release:true}});
}`}]
    if (kind === 'program') extra.push({path: 'device.md', content: `---
name: device
description: Independent interactive child program.
language: javascript
port:
  input: true
  output: true
  limits: {messages: 32, bytes: 65536, pending: 4}
---
export default async function(input, tools, context) {
  if (!input.quiet) context.emit({counter:1, bytes:'AQIDBA=='});
  const message = await context.receive();
  if (message.content.release !== true) throw new Error('Wrong input');
  return {released:true};
}`})
    const machine = await compose(store, owner => {
      communication = new Communication(owner, clock, grants)
      return [...(kind === 'tool' ? [device] : []), ...communication.bindings]
    }, 3, {clock, load: compositionLoader(new ModelCatalog([]), grants, runtime)})
    t.after(async () => {await machine.close(); await runtime.close()})
    const root = await machine.prepare(buildComposition([{path: 'interact.md', content: source}, ...extra], 'interact', [], grants), grants)
    const limits = {calls: 12, steps: 50, concurrency: 3, deadline: Date.now() + 10000}
    const id = await machine.invoke(root, 'interact', {}, limits)
    const outcome = await machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify({outcome, calls: machine.inspect(id).calls.map(call => ({id: call.id, target: call.target?.id, outcome: call.outcome}))}))
    const result = outcome.content as any
    assert.deepEqual(result.first.records[0].content, {counter: 1, bytes: 'AQIDBA=='})
    assert.equal(result.first.outcome, null)
    assert.equal(result.final.outcome.status, 'completed'); assert.equal(result.final.remaining, 0)
    assert.equal(kind === 'tool' ? dispatches : machine.executions.filter(view => view.target.definition.name === 'device').length, 1)
    const send = machine.inspect(id).calls.find(call => call.target?.id === "machine.call.send")!
    const sendBinding = communication!.bindings.find(binding => binding.id === "machine.call.send")!
    assert.ok('tool' in sendBinding)
    const recovered = await sendBinding.tool.recover!({call: result.receipt.callId, content: {release: true}}, {id: send.id, signal: new AbortController().signal})
    assert.deepEqual(recovered?.content, result.sent)
    const page = await machine.read(result.receipt.executionId ?? result.receipt.callId)
    assert.equal(page.records.filter(record => record.direction === 'input').length, 1)
    const quiet = await machine.invoke(root, 'interact', {quiet: true}, limits)
    const quietOutcome = await machine.run(quiet)
    assert.equal(quietOutcome.status, 'completed', JSON.stringify(quietOutcome))
    const waited = quietOutcome.content as any
    assert.deepEqual(waited.first.records, []); assert.equal(waited.first.outcome, null)
    assert.equal(waited.first.remaining, 0); assert.equal(waited.result.released, true)
    for (const operation of ["machine.call.read", "machine.call.send"]) {
      const sibling = await machine.invoke(root, 'interact', {sibling: operation}, limits)
      const siblingDenied = await machine.run(sibling)
      assert.equal(siblingDenied.status, 'failed')
      assert.match(JSON.stringify(siblingDenied.content), /owned by this invocation/)
      const foreignSource = source.replace("return tools[input.operation]({call:input.foreign, content:'forged'})", operation === "machine.call.read"
        ? "return tools[\"machine.call.read\"]({call:input.foreign})" : "return tools[\"machine.call.send\"]({call:input.foreign, content:'forged'})")
      const other = await machine.prepare(buildComposition([{path: 'interact.md', content: foreignSource}, ...extra], 'interact', [], grants), grants)
      const foreign = await machine.invoke(other, 'interact', {foreign: result.receipt.callId, operation} as Json, limits)
      const denied = await machine.run(foreign)
      assert.equal(denied.status, 'failed')
      assert.match(JSON.stringify(denied.content), /owned by this invocation/)
    }
  })
})
