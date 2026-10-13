import {outcomeReference, type Outcome} from '../machine/control/call.ts'
import {address as contentAddress} from '../machine/memory/value.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ExecutionData } from '../composition/execution-data.ts'
import type { ExecutionView } from '../machine/control/execution.ts'
import type { Json } from '../machine/memory/value.ts'

// A conversation is started without an invocation value: its input is null and
// its context is the port. A child selecting $.parent.input must learn that,
// not read "a pending call has no output".
test('selecting the input of a caller started without one names the conversation case', async () => {
  const conversation = {id: 'root/execution/1', parentCallId: null, input: null, position: undefined, calls: [], target: {id: 'conv', version: 1}} as unknown as ExecutionView
  const child = {id: 'root/call/3/0/execution', parentCallId: 'root/call/3/0', input: 'sha256:goal', position: undefined, target: {id: 'child', version: 1},
    calls: [{id: 'root/call/4/0', args: null, outcome: undefined, dispatched: false, childId: undefined, target: {definition: {name: "machine.context.read"}}}]} as unknown as ExecutionView
  const data = new ExecutionData({
    atCall: async id => id === 'root/call/3/0' ? conversation : id === 'root/call/4/0' ? child : (() => { throw new Error('unknown call ' + id) })(),
    value: async address => address === 'sha256:goal' ? {goal: 'Build it'} : (() => { throw new Error('unknown ' + address) })(),
  })
  const own = await data.select('root/call/4/0', ['$.input.goal']) as {values: Record<string, unknown>}
  assert.equal(own.values['$.input.goal'], 'Build it')
  await assert.rejects(data.select('root/call/4/0', ['$.parent.input']), /started without an invocation input, as a conversation is\. Omit select/)
  await assert.rejects(data.select('root/call/4/0', ['$.input.absent']), /unavailable at \$\.input\.absent; select an existing input/)
  // A builder asked for its own input and its caller's in one read, twice in two trials, and lost both.
  // What exists is returned; what does not is named with its reason; nothing resolved is still a refusal.
  const both = await data.select('root/call/4/0', ['$.input.goal', '$.parent.input']) as {values: Record<string, unknown>; unavailable?: Record<string, string>}
  assert.deepEqual(both.values, own.values)
  assert.match(both.unavailable!['$.parent.input']!, /started without an invocation input, as a conversation is/)
  assert.equal((own as {unavailable?: unknown}).unavailable, undefined, 'A complete read names nothing unavailable')
  await assert.rejects(data.select('root/call/4/0', ['$.parent.input', '$.input.absent']), /as a conversation is.*unavailable at \$\.input\.absent/)
  await assert.rejects(data.select('root/call/4/0', ['$.input.goal', '$']), /selects \$\.input or \$\.calls\[index\]/, 'An invalid selection still refuses the request')
})

// Code continuing a checkpoint knows the call's ID from the caller's notification,
// not its index: the bare list gives identities, the index then gives the result.
test('the bare calls list selects identities, and an index selects one recorded result', async () => {
  const checkpoint = {status: 'failed', content: {reason: 'Call allowance exhausted before inference', position: 'verify', input: {goal: 'g'}}}
  const conversation = {id: 'root/execution/1', parentCallId: null, input: null, position: undefined, target: {id: 'conv', version: 1}, calls: [
    {id: 'root/call/2/0', args: 'sha256:a', outcome: outcomeReference({status: 'completed', content: 'text'}), target: {definition: {name: 'generate'}}},
    {id: 'root/call/3/0', args: 'sha256:b', outcome: outcomeReference(checkpoint as Outcome), childId: 'root/call/3/0/execution', target: {definition: {name: 'develop'}}},
    {id: 'root/call/5/0', args: null, outcome: undefined, dispatched: true, target: {definition: {name: 'resume'}}},
  ]} as unknown as ExecutionView
  const child = {id: 'root/call/5/0/execution', parentCallId: 'root/call/5/0', input: 'sha256:in', position: undefined, target: {id: 'resume', version: 1},
    calls: [{id: 'root/call/6/0', args: null, outcome: undefined, dispatched: false, target: {definition: {name: "machine.context.read"}}}]} as unknown as ExecutionView
  const data = new ExecutionData({
    atCall: async id => id === 'root/call/5/0' ? conversation : id === 'root/call/6/0' ? child : (() => { throw new Error('unknown call ' + id) })(),
    value: async address => ({[contentAddress(checkpoint)]: checkpoint, 'sha256:in': {call: 'root/call/3/0'}, 'sha256:b': {goal: 'g'}} as Record<string, Json>)[address] ?? (() => { throw new Error('unknown ' + address) })(),
  })
  const list = await data.select('root/call/6/0', ['$.parent.calls']) as {values: Record<string, {id: string; name: string; status: string}[]>}
  assert.deepEqual(list.values['$.parent.calls'], [
    {id: 'root/call/2/0', name: 'generate', status: 'completed'},
    {id: 'root/call/3/0', name: 'develop', status: 'failed'},
    {id: 'root/call/5/0', name: 'resume', status: 'running'}])
  const index = list.values['$.parent.calls']!.findIndex(call => call.id === 'root/call/3/0')
  const result = await data.select('root/call/6/0', [`$.parent.calls[${index}].outcome`, `$.parent.calls[${index}].input`]) as {values: Record<string, unknown>}
  assert.deepEqual(result.values[`$.parent.calls[${index}].outcome`], checkpoint)
  assert.deepEqual(result.values[`$.parent.calls[${index}].input`], {goal: 'g'})
  await assert.rejects(data.select('root/call/6/0', ['$.parent.calls.id']), /explicit array index.*bare \$\.calls/)
})

