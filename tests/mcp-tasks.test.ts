import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {httpMCP, operation, payload, originalSchema} from './fixtures/mcp.ts'
import type {Task} from '@modelcontextprotocol/sdk/types.js'

async function taskPeer(t: TestContext, status: Task['status'] = 'completed') {
  const f = await httpMCP(t)
  const receipt: Task = {taskId: 'original-task', status: 'working', ttl: 600000, pollInterval: 1,
    createdAt: '2026-10-13T00:00:00Z', lastUpdatedAt: '2026-10-13T00:00:00Z'}
  const methods: string[] = []
  let failure = false, held = false, polls = 0
  f.setTools([{name: 'generate', description: 'Task operation', inputSchema: originalSchema, execution: {taskSupport: 'required'}},
    {name: 'inspect', description: 'Independent read', inputSchema: originalSchema}])
  f.intercept((message, response) => {
    methods.push(message.method)
    let result: unknown
    if (message.method === 'initialize') result = {protocolVersion: '2025-11-25',
      capabilities: {tools: {}, tasks: {requests: {tools: {call: {}}}}}, serverInfo: {name: 'controlled-tasks', version: '1'}}
    else if (message.method === 'tools/call') {
      if (message.params.name !== 'generate') return false
      assert.deepEqual(message.params.task, {})
      result = {task: receipt}
    } else if (message.method === 'tasks/get') {
      assert.equal(message.params.taskId, receipt.taskId)
      if (failure) {failure = false; response.destroy(); return true}
      result = {...receipt, status: held || ++polls < 2 ? 'working' : status}
    } else if (message.method === 'tasks/result') {
      assert.equal(message.params.taskId, receipt.taskId)
      result = {content: [{type: 'text', text: status === 'completed' ? 'Original completed result' : 'Original terminal explanation'}],
        isError: status !== 'completed', structuredContent: {original: true, status}}
    } else return false
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
    return true
  })
  await f.mcp.reconnect('remote')
  const waitForRead = async () => {
    const end = Date.now() + 5000
    while (!methods.includes('tasks/get')) {
      assert.ok(Date.now() < end, 'The original task reaches observation')
      await new Promise(resolve => setTimeout(resolve, 2))
    }
  }
  return {f, methods, receipt, waitForRead, failNextRead() {failure = true}, hold() {held = true}, release() {held = false}}
}

for (const status of ['completed', 'failed', 'cancelled'] as const)
  test(`MCP Tasks returns the original ${status} result through one Control call`, async t => {
    const {f, methods} = await taskPeer(t, status)
    const result = await f.run(operation(f.binding, 'generate').target)
    assert.equal(result.result.status, status === 'completed' ? 'completed' : 'failed')
    const content = payload({isError: status !== 'completed', content: result.result.content})
    assert.deepEqual(content.result.structuredContent, {original: true, status})
    assert.equal(f.observed.effects, 1)
    assert.equal(methods.filter(method => method === 'tasks/result').length, 1)
    assert.equal(result.view.calls.length, 1, 'Protocol polling does not create model or business calls')
  })

test('a lost task status reply recovers the same task without repeating tools/call', async t => {
  // The first status read loses its response after the task receipt is durable.
  // Control owns transport retries; a direct call exposes the recovery request.
  const configured = await taskPeer(t)
  configured.failNextRead()
  const first = await configured.f.call('generate', {value: 'ok'}, {id: 'recover-task'})
  assert.equal(first.retry?.mode, 'recover')
  await configured.f.reopen()
  const second = await configured.f.call('generate', {value: 'ok'}, {id: 'recover-task', attempt: {id: 'transport-attempt-1', number: 1}})
  assert.equal(second.isError, false)
  assert.equal(configured.f.observed.effects, 1)
})

test('lost task-receipt persistence acknowledgement does not submit a second task', async t => {
  const {f} = await taskPeer(t)
  let lost = false
  f.onSave(async (stage, value) => {
    if (stage === 'after' && !lost && value && typeof value === 'object' && 'task' in value) {
      lost = true; throw new Error('Controlled lost task receipt acknowledgement')
    }
  })
  const result = await f.run(operation(f.binding, 'generate').target)
  assert.equal(result.result.status, 'completed')
  assert.equal(lost, true); assert.equal(f.observed.effects, 1)
})

test('aborting task observation preserves the task for recovery instead of claiming remote cancellation', async t => {
  const {f, methods, hold, release, waitForRead} = await taskPeer(t)
  hold()
  const controller = new AbortController()
  const pending = f.call('generate', {value: 'ok'}, {id: 'interrupted-task', signal: controller.signal})
  await waitForRead()
  controller.abort()
  await assert.rejects(pending)
  assert.equal(methods.includes('tasks/cancel'), false)
  await f.reopen(); release()
  const result = await f.call('generate', {value: 'ok'}, {id: 'interrupted-task'})
  assert.equal(result.isError, false); assert.equal(f.observed.effects, 1)
})

test('a durable remote task releases dispatch ordering while retaining logical call capacity', async t => {
  const {f, hold, release, waitForRead} = await taskPeer(t)
  hold()
  const controller = new AbortController()
  t.after(() => controller.abort())
  const pending = f.call('generate', {value: 'ok'}, {id: 'working-task', signal: controller.signal})
  // Prevent an unhandled rejection if an assertion interrupts the owner.
  void pending.catch(() => {})
  await waitForRead()
  const read = await f.call('inspect', {value: 'ok'}, {signal: AbortSignal.timeout(3000)})
  assert.equal(read.isError, false, 'An independent read does not await remote task completion')
  assert.equal(f.observed.effects, 1)
  release()
  assert.equal((await pending).isError, false)
})

test('reopening the actual Control execution observes its original MCP task and preserves one call', async t => {
  const {f, hold, release, waitForRead} = await taskPeer(t)
  hold()
  const id = await f.machine.start('main', {target: operation(f.binding, 'generate').target, args: {value: 'ok'}},
    ['resource'], {calls: 20, steps: 40, concurrency: 2, deadline: f.clock.now() + 600000})
  const original = f.machine.run(id).catch(error => error)
  await waitForRead()
  const callId = f.machine.inspect(id).calls[0]!.id
  // The execution owner closes first, fencing late observations while the
  // component joins its transport. Reopening uses Control's recover dispatch.
  await f.machine.close(); await original
  await f.reopen(); release()
  const result = await f.machine.run(id)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(f.machine.inspect(id).calls.map(call => call.id), [callId])
  assert.equal(f.observed.effects, 1)
})

test('remote task lifetime can exceed the per-request transport timeout', {timeout: 90000}, async t => {
  const {f, receipt, methods} = await taskPeer(t)
  receipt.pollInterval = 31000
  const result = await f.run(operation(f.binding, 'generate').target)
  assert.equal(result.result.status, 'completed')
  assert.equal(f.observed.effects, 1)
  assert.equal(methods.filter(method => method === 'tasks/get').length, 2)
  assert.equal(result.view.calls.length, 1)
})
