import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Client, selectedHome} from '../clients/app/src/client.ts'
import {Api} from '../clients/shared/api.ts'
import {Host} from '../composition/host.ts'
import {Agents} from '../machine/agents.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {Binding} from '../machine/control/step.ts'
import {setup} from './helpers.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'

for (const mode of ['main', 'selected', 'launcher', 'independent-launcher', 'different-generation-launcher'] as const) test(`late existing Home readiness: ${mode}`, async t => {
  const chat: Binding = {id: 'chat', version: '1', definition: {name: 'chat', description: 'Readiness witness'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}},
    step: () => ({state: null, consume: [], calls: [], wait: true})}
  const f = await setup([chat]), clock = new SystemClock()
  const entry = {target: 'chat', permissions: [], conversation: true as const}
  const limits = {calls: 4, steps: 32, concurrency: 2, timeout: 60000}
  const machine = await hostAgentMachine(f, entry), owner = new Agents(machine, {entry, limits}, clock)
  const home = await owner.start(hostAgentId('chat'), undefined, 'retained-home')
  const other = mode === 'selected' ? await owner.start(hostAgentId('chat'), undefined, 'separate-work') : undefined
  const token = 'home-readiness-witness-token-00000000', server = new Host(machine, {entry, executionId: home, limits, token}, clock)
  const url = await server.listen()
  let ready = false, writes = 0
  const request: typeof fetch = async (input, init) => {
    if (init?.method && init.method !== 'GET') writes++
    const response = await fetch(input, init), path = new URL(String(input)).pathname
    if (path === '/machine') {
      const value = await response.json()
      return Response.json({...value, ...(ready ? {home: {agentId: hostAgentId('chat'), instanceId: home},
        ...(mode.startsWith('different-generation') ? {generation: value.generation + 1} : {})}
        : mode === 'selected' ? {home: undefined} : mode.endsWith('launcher') ? {
          agents: value.agents.map(({executionId: _execution, instanceId: _instance, ...agent}: Record<string, unknown>) => agent),
          home: {agentId: hostAgentId('chat')},
        } : {agents: [], entry: undefined, home: undefined})})
    }
    if (!ready && mode !== 'selected' && path === '/instances') return Response.json({...await response.json(), items: [], more: false})
    return response
  }
  const values = new Map<string, string>(), client = new Client(new Api({url, token}, request),
    {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}},
    () => 'unsubmitted-input', mode.startsWith('independent') ? 'independent' : 'main')
  t.after(async () => {client.close(); await server.close()})
  await client.connect()
  assert.equal(client.snapshot().status, 'connected', JSON.stringify(client.snapshot()))
  if (other) {
    await client.selectInstance(other)
    await client.conversation!.edit({text: 'Keep my original draft', attachments: []})
  } else if (mode.endsWith('launcher')) {
    assert.ok(client.conversation)
    assert.equal(client.snapshot().instanceId, undefined)
    assert.equal(selectedHome(client.snapshot()), true, 'The verified Home launcher is already a chat view before its instance is ready')
    await client.conversation.edit({text: 'Keep the draft I typed during startup', attachments: []})
  } else assert.equal(client.conversation, undefined)
  const original = client.conversation
  const revision = machine.revision, executions = machine.executions.map(item => item.id)
  ready = true
  await client.refreshAgents()
  if (mode === 'main' || mode === 'launcher') {
    assert.equal(client.snapshot().instanceId, home)
    assert.equal(client.conversation?.snapshot().executionId, home)
    assert.equal(client.snapshot().status, 'connected')
    assert.equal(selectedHome(client.snapshot()), true)
    if (original) {
      assert.equal(client.conversation, original, 'Home readiness must retain the original draft owner')
      assert.equal(client.conversation.snapshot().draft.text, 'Keep the draft I typed during startup')
    }
  } else if (other) {
    assert.equal(client.snapshot().instanceId, other)
    assert.equal(client.conversation!.snapshot().draft.text, 'Keep my original draft')
  } else {
    if (mode === 'independent-launcher') {
      assert.equal(client.conversation, original)
      assert.equal(client.snapshot().instanceId, undefined)
      assert.equal(client.conversation?.snapshot().draft.text, 'Keep the draft I typed during startup')
    } else assert.equal(client.conversation, undefined)
    if (mode.startsWith('different-generation')) assert.equal(client.snapshot().status, 'offline')
  }
  assert.equal(writes, 0, 'Observing a ready Home must not start or replay work')
  assert.equal(machine.revision, revision)
  assert.deepEqual(machine.executions.map(item => item.id), executions)
})

// A fresh desktop signed in while it was still installing its agents: the view
// connected with nothing to show and stayed on "Your Home agent is unavailable".
test('a view that connected while its machine installed Home opens Home once the machine publishes it', async t => {
  const chat: Binding = {id: 'chat', version: '1', definition: {name: 'chat', description: 'Installation witness'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}},
    step: () => ({state: null, consume: [], calls: [], wait: true})}
  const f = await setup([chat]), clock = new SystemClock()
  const entry = {target: 'chat', permissions: [], conversation: true as const}
  const limits = {calls: 4, steps: 32, concurrency: 2, timeout: 60000}
  const machine = await hostAgentMachine(f, entry)
  const token = 'home-installation-witness-token-0000', server = new Host(machine, {entry, limits, token}, clock)
  const url = await server.listen()
  let installed = false, writes = 0
  const request: typeof fetch = async (input, init) => {
    if (init?.method && init.method !== 'GET') writes++
    const response = await fetch(input, init)
    if (new URL(String(input)).pathname !== '/machine') return response
    const value = await response.json()
    return Response.json(installed ? {...value, home: {agentId: hostAgentId('chat')}}
      : {...value, initializing: true, agents: [], entry: undefined, home: {installation: 'chat'}})
  }
  const values = new Map<string, string>(), client = new Client(new Api({url, token}, request),
    {read: async key => values.get(key) ?? null, write: async (key, value) => {values.set(key, value)}}, () => 'unsubmitted-input')
  t.after(async () => {client.close(); await server.close()})
  await client.connect()
  assert.equal(client.snapshot().initializing, true)
  assert.equal(client.conversation, undefined)
  installed = true
  await client.refreshAgents()
  assert.equal(client.snapshot().initializing, false)
  assert.equal(selectedHome(client.snapshot()), true, 'The published Home replaces the empty view')
  assert.ok(client.conversation, 'Home shows its conversation launcher')
  assert.equal(client.snapshot().instanceId, undefined)
  assert.equal(writes, 0, 'Showing Home does not start work')
})
