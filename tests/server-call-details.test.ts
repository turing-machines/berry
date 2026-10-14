import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setup, program, tool, TestClock} from './helpers.ts'
import {hostAgentMachine} from './fixtures/host-agent.ts'
import {configuration, token} from './fixtures/server-bindings.ts'
import {Host} from '../composition/host.ts'
import type {Json} from '../machine/memory/value.ts'
import {Api} from '../clients/shared/api.ts'

test('explicit single-call inspection retains exact ordinary data without publishing model payloads or executing work', async t => {
  let dispatched = 0
  const main = program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: 'echo', args: {text: 'Original 🍓\r\n'}}, {target: 'generate', args: {private: 'model request'}}]}
    : {state, consume: results.map(result => result.id), calls: [], result: {status: 'completed', content: []}})
  const clock = new TestClock(), f = await setup([main,
    tool(async args => {dispatched++; return {isError: false, content: args as Json}}),
    tool(async () => {dispatched++; return {isError: false, content: {private: 'model continuation'}}}, 'generate')], undefined, clock)
  const entry = {target: 'main', permissions: ['echo', 'generate']}, machine = await hostAgentMachine(f, entry)
  const host = new Host(machine, {...configuration, entry}, clock), url = await host.listen()
  t.after(() => host.close())
  const id = await machine.start('main', {}, entry.permissions, {calls: 8, steps: 32, concurrency: 2, deadline: clock.now() + 10000})
  await machine.run(id)
  const api = new Api({url, token}, fetch), signal = AbortSignal.timeout(5000), revision = machine.revision
  const listing = await api.calls(id, signal)
  assert.equal(listing.calls.length, 2)
  assert.ok(listing.calls.every(call => call.args === undefined && call.outcome === undefined))
  const index = listing.calls.findIndex(call => call.name === 'echo'), call = listing.calls[index]!
  const detail = await api.callDetails(id, index, call.id, signal)
  assert.deepEqual(detail.args, {text: 'Original 🍓\r\n'})
  assert.deepEqual(detail.outcome, {status: 'completed', content: {text: 'Original 🍓\r\n'}})
  const modelIndex = listing.calls.findIndex(call => call.name === 'generate')
  const model = await api.callDetails(id, modelIndex, listing.calls[modelIndex]!.id, signal)
  assert.equal(model.args, undefined); assert.equal(model.outcome, undefined)
  await assert.rejects(api.callDetails(id, index, 'another-call', signal), /Activity changed/)
  for (const query of ['details=true&limit=128', 'details=false&limit=1', 'details=true&details=true&limit=1'])
    assert.equal((await fetch(`${url}/executions/${encodeURIComponent(id)}/calls?${query}`, {headers: {authorization: `Bearer ${token}`}})).status, 400)
  assert.equal((await fetch(`${url}/executions/${encodeURIComponent(id)}/calls?limit=1&details=true`)).status, 401)
  assert.equal(dispatched, 2); assert.equal(machine.revision, revision)
})
