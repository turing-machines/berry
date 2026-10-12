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
import {Api} from '../clients/shared/api.ts'
import {agentPermissionsFixture, initialPermissions, permittedTools} from './fixtures/agent-permissions.ts'

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) {if (await check()) return; await delay(5)}
  assert.fail('The expected permission boundary was not reached')
}

const limits = {calls: 64, steps: 128, concurrency: 2, timeout: 30000}
const permissions = ['openrouter-haiku', 'higgsfield.mcp']
const bytes = () => packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Remember the user's site and use explicitly granted connections.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 128, bytes: 262144, pending: 8}}
tools: []
---
Remember the site. Load Higgsfield only when the user asks.`}], 'main'),
{name: 'test/live-permissions', version: '1'}, {builder: {title: 'Builder', description: 'Live permissions witness.', entry: 'main'}})

test('reviewed permission changes apply at an idle conversation boundary without reopening the host or replaying work', async t => {
  const requests: any[] = [], effects: string[] = [], clock = new SystemClock(), code = new JavaScript()
  let reply: 'remember' | 'load' | 'invoke' | 'answer' = 'remember'
  const catalog = models([new OpenRouterComponent()], {openrouter: 'fixture'}, async (_url, init) => {
    const request = JSON.parse(init!.body as string); requests.push(request)
    let message: any = {role: 'assistant', content: 'Remembered NOCTURNE'}
    if (reply === 'load') {
      reply = 'invoke'
      message = {role: 'assistant', content: null, tool_calls: [{id: 'load', type: 'function', function: {name: 'load_tool', arguments: '{"id":"higgsfield.mcp"}'}}]}
    } else if (reply === 'invoke') {
      const tool = request.tools?.find((item: any) => item.function.description === 'Read the controlled Higgsfield balance.')
      reply = 'answer'
      message = tool ? {role: 'assistant', content: null, tool_calls: [{id: 'balance', type: 'function', function: {name: tool.function.name, arguments: '{}'}}]}
        : {role: 'assistant', content: 'Access is not granted'}
    } else if (reply === 'answer') message = {role: 'assistant', content: 'NOCTURNE retained; balance checked'}
    return Response.json({choices: [{finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message}]})
  }, ['openrouter-haiku'])
  const machine = await compose(new MemoryStore(), () => [...catalog.bindings,
    {id: 'higgsfield.mcp', version: 'controlled', tool: {definition: {name: 'higgsfield.mcp', description: 'Read the controlled Higgsfield balance.',
      input: {type: 'object', properties: {}, additionalProperties: false}}, execute: async () => {
      effects.push('balance'); return {isError: false, content: {balance: 17}}
    }}}], 2, {clock, load: compositionLoader(catalog, permissions, code)})
  const token = 'live-permissions-controlled-owner-token-32-chars'
  const host = new Host(machine, {limits, token}, clock)
  t.after(async () => {await host.close(); await code.close()})
  const api = new Api({url: await host.listen(), token}, fetch), signal = AbortSignal.timeout(20000)
  const agents = new Agents(machine, {limits}, clock)
  const originalPreparation = await machine.prepare(bytes(), ['openrouter-haiku'])
  let selection = await machine.selectInstallation('builder', 0, originalPreparation)
  const instance = await agents.start(agents.list()[0]!.id, undefined, 'original')
  const waitIdle = async (minimum: number) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const latest = machine.inspect(machine.queries.latest(instance))
      if (requests.length >= minimum && latest.status === 'idle') return latest
      await delay(5)
    }
    assert.fail('The conversation did not settle')
  }
  await machine.send(instance, {id: 'site', content: 'Remember my site NOCTURNE'})
  const original = await waitIdle(1), acceptedCalls = address(original.calls)
  const granted = await machine.prepare(bytes(), permissions)
  selection = await machine.selectInstallation('builder', selection.version, granted)
  assert.equal(machine.queries.latest(instance), instance, 'Selection alone does not rewrite an accepted conversation')
  const review = await api.reviewConversationUpdate(instance, instance, granted, signal)
  const next = await api.applyConversationUpdate(review, signal)
  assert.notEqual(next, instance)
  assert.equal(await api.applyConversationUpdate(review, signal), next, 'Lost acknowledgement joins the recorded successor')
  assert.equal(address(machine.inspect(instance).calls), acceptedCalls)
  assert.equal(machine.inspect(instance).permissions.includes('higgsfield.mcp'), false)
  assert.equal(machine.inspect(next).permissions.includes('higgsfield.mcp'), true)
  assert.deepEqual(effects, []); assert.equal(requests.length, 1, 'Applying configuration does not invoke the model')
  await assert.rejects(machine.sendInstance(instance, {id: 'old-observer', content: 'Old delegated input'},
    {...limits, deadline: clock.now() + limits.timeout}), /authority changed/)
  reply = 'load'
  await api.sendInput(instance, {id: 'check', content: 'Check my Higgsfield balance'}, signal)
  await waitIdle(4)
  assert.deepEqual(effects, ['balance'])
  assert.match(JSON.stringify(requests[1].messages), /Remember my site NOCTURNE/)
  const revoked = await machine.prepare(bytes(), ['openrouter-haiku'])
  selection = await machine.selectInstallation('builder', selection.version, revoked)
  const revokeReview = await api.reviewConversationUpdate(instance, next, revoked, signal)
  const final = await api.applyConversationUpdate(revokeReview, signal)
  assert.equal(machine.inspect(final).permissions.includes('higgsfield.mcp'), false)
  reply = 'load'
  await api.sendInput(instance, {id: 'after-revoke', content: 'Can you still check Higgsfield?'}, signal)
  await waitIdle(6)
  assert.deepEqual(effects, ['balance'], 'Revoked loaded schemas cannot dispatch from the following turn')
  assert.deepEqual(requests.at(-1).tools ?? [], [], 'Revocation removes the previously loaded provider schema from subsequent model requests')
})

test('a user selection survives closing its UI, waits for the accepted response and applies without changing agent defaults', async t => {
  const f = await agentPermissionsFixture(), token = 'durable-permissions-controlled-owner-token-32'
  const host = new Host(f.machine, {limits: f.limits, token}, f.clock)
  t.after(async () => {f.release(); await host.close(); await f.close()})
  const api = new Api({url: await host.listen(), token}, fetch), signal = AbortSignal.timeout(20000)
  const before = await api.conversationSettings(f.id, signal), defaults = address(f.machine.selections)
  assert.equal((await f.ui.surfaces.list()).length, 0, 'Grant configuration has no Gen UI publication dependency')
  assert.equal(before.status, 'applied'); assert.deepEqual(before.permissions, initialPermissions)
  f.hold()
  await api.sendInput(f.id, {id: 'site', content: 'Remember my NOCTURNE website'}, signal)
  await until(() => f.requests.length === 1)
  const pending = await api.configureConversation(f.id, before.version, permittedTools, signal)
  assert.equal(pending.status, 'pending'); assert.deepEqual(pending.appliedPermissions, initialPermissions)
  assert.equal(f.machine.queries.latest(f.id), f.id)
  assert.equal(f.machine.inspect(f.id).permissions.includes('higgsfield.mcp'), false)
  const repeated = await api.sendInput(f.id, {id: 'site', content: 'Remember my NOCTURNE website'}, signal)
  assert.equal(repeated.executionId, f.id, 'An accepted message receipt remains recoverable while configuration is pending')
  await assert.rejects(api.sendInput(f.id, {id: 'too-early', content: 'Use new access now'}, signal), /pending/)
  await assert.rejects(f.machine.sendInstance(f.id, {id: 'other-transport', content: 'Bypass the HTTP settings adapter'},
    {...f.limits, deadline: f.clock.now() + f.limits.timeout}), /pending/,
    'UI actions, communication and observers share the same domain input admission')
  assert.equal((await f.machine.sendInstance(f.id, {id: 'site', content: 'Remember my NOCTURNE website'},
    {...f.limits, deadline: f.clock.now() + f.limits.timeout})).executionId, f.id,
    'The original receipt remains recoverable through every transport while settings are pending')
  await assert.rejects(api.configureConversation(f.id, before.version, initialPermissions, signal), /changed/)
  f.release()
  await until(async () => (await api.conversationSettings(f.id, signal)).status === 'applied')
  const applied = await api.conversationSettings(f.id, signal)
  assert.equal(applied.version, pending.version)
  assert.equal(f.requests.length, 1, 'Selection and automatic activation perform no inference')
  assert.deepEqual(f.effects, [])
  assert.equal(address(f.machine.selections), defaults, 'The scope is this conversation, not every future agent')
  assert.equal(f.machine.inspect(f.id).permissions.includes('higgsfield.mcp'), false)
  f.stage('load')
  await api.sendInput(f.id, {id: 'use', content: 'Check Higgsfield for NOCTURNE'}, signal)
  await until(() => f.effects.length === 1 && f.machine.inspect(f.machine.queries.latest(f.id)).status === 'idle').catch(error => {
    assert.fail(JSON.stringify({error: String(error), effects: f.effects, executions: f.machine.executions.map(execution => ({
      name: execution.target.definition.name, outcome: execution.outcome, calls: execution.calls.map(call => ({name: call.target?.definition.name, outcome: call.outcome})),
    }))}))
  })
  assert.match(JSON.stringify(f.requests[1].messages), /Remember my NOCTURNE website/)
  const originalCalls = address(f.machine.inspect(f.id).calls)
  const denied = await api.configureConversation(f.id, applied.version, initialPermissions, signal)
  assert.equal(denied.status, 'applied')
  f.stage('load')
  const beforeDenied = f.requests.length
  await api.sendInput(f.id, {id: 'denied', content: 'Check again after revocation'}, signal)
  await until(() => f.requests.length >= beforeDenied + 2 && f.machine.inspect(f.machine.queries.latest(f.id)).status === 'idle')
  assert.deepEqual(f.effects, ['balance'])
  assert.equal(address(f.machine.inspect(f.id).calls), originalCalls)
  const version = (await api.conversationSettings(f.id, signal)).version
  await assert.rejects(api.configureConversation(f.id, version, permittedTools, signal,
    {machineId: f.machine.id, generation: f.machine.generation + 1}), /different machine generation/)
  await assert.rejects(api.configureConversation(f.id, version, [...initialPermissions, 'invented.tool'], signal), /permission|grant|unknown/i)
  assert.equal((await api.conversationSettings(f.id, signal)).version, version)
  assert.equal((await f.ui.surfaces.list()).length, 0, 'Grant/revoke and activation never manufacture a UI surface')
})

test('retained pending permissions activate when their owner reopens without replaying prior model work', async t => {
  let f = await agentPermissionsFixture(), running: Promise<unknown> | undefined, host: Host | undefined
  t.after(async () => {f.release(); await host?.close(); await f.close(); await running?.catch(() => {})})
  f.hold()
  await f.machine.send(f.id, {id: 'original', content: 'Remember NOCTURNE across reopening'})
  running = f.machine.run(f.id)
  await until(() => f.requests.length === 1)
  const pending = await f.agents.configure(f.id, 0, permittedTools)
  assert.equal(pending.status, 'pending')
  f.release()
  await until(() => f.machine.inspect(f.id).status === 'idle')
  assert.equal((await f.agents.settings(f.id)).status, 'pending', 'No Host configuration pass is running')
  const id = f.id, calls = address(f.machine.inspect(id).calls), records = await Array.fromAsync(f.store.read())
  await f.close(); await assert.rejects(running, /Control is closed/)
  f = await agentPermissionsFixture(new MemoryStore(records))
  assert.equal(f.id, id)
  host = new Host(f.machine, {limits: f.limits, token: 'reopen-permissions-controlled-owner-token-32'}, f.clock)
  await host.listen()
  await until(async () => (await f.agents.settings(id)).status === 'applied')
  assert.equal(f.requests.length, 0); assert.deepEqual(f.effects, [])
  assert.equal(address(f.machine.inspect(id).calls), calls)
  assert.equal((await f.agents.settings(id)).version, pending.version)
  await f.agents.sendInput(id, {id: 'continue', content: 'What was my site?'}, {...f.limits, deadline: f.clock.now() + f.limits.timeout})
  await until(() => f.requests.length === 1 && f.machine.inspect(f.machine.queries.latest(id)).status === 'idle')
  assert.match(JSON.stringify(f.requests[0].messages), /Remember NOCTURNE across reopening/)
})

test('a retained grant removed from the live machine ceiling remains visible and removable without Gen UI', async t => {
  let ceiling: readonly string[] = permittedTools
  const f = await agentPermissionsFixture(undefined, 60000, new JavaScript(), () => ceiling)
  const host = new Host(f.machine, {limits: f.limits, token: 'retained-choice-controlled-owner-token-32'}, f.clock)
  t.after(async () => {await host.close(); await f.close()})
  await host.listen()
  await until(() => f.machine.inspect(f.id).status === 'idle')
  const selected = await f.agents.configure(f.id, 0, permittedTools)
  assert.equal(selected.status, 'applied')
  ceiling = initialPermissions
  const current = await f.agents.settings(f.id)
  assert.equal(current.choices.find(choice => choice.id === 'higgsfield.mcp')?.available, false)
  assert.ok(current.permissions.includes('higgsfield.mcp'))
  const removed = await f.agents.configure(f.id, current.version, initialPermissions)
  assert.equal(removed.status, 'applied')
  assert.ok(!removed.appliedPermissions.includes('higgsfield.mcp'))
  assert.equal(f.requests.length, 0)
  assert.equal((await f.ui.surfaces.list()).length, 0)
})
