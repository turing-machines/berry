import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {setup, program, tool, TestClock} from './helpers.ts'
import {hostAgentId, hostAgentMachine} from './fixtures/host-agent.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'
import {ActivityReports, activityRows, outcomeText} from '../clients/app/src/activity.ts'
import {TranscriptWriter} from '../components/acp/transcript.ts'

test('HTTP activity observes live nested and parallel calls across pages without opening test instances', async t => {
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
  let running = 0
  const relay = (name: string, child: string) => program(({state, results}) => state === null
    ? {state: true, consume: [], calls: [{target: child}]}
    : {state, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: []}}, name)
  const bindings = [program(({state, results}) => {
    if (state === null) return {state: 0, consume: [], calls: [{target: 'coordinator'}, {target: 'marker'}]}
    const count = Number(state) + results.length
    return {state: count, consume: results.map(item => item.id), calls: [],
      ...(count === 2 ? {result: {status: 'completed' as const, content: []}} : {})}
  }, 'main'), relay('coordinator', 'worker'),
    tool(async () => ({isError: false, content: 'READY'}), 'marker'),
    program(({state, results}) => {
      if (state === null) return {state: 0, consume: [], calls: Array.from({length: 130}, (_, index) => ({target: 'probe', args: String(index)}))}
      const count = Number(state) + results.length
      return {state: count, consume: results.map(item => item.id), calls: [],
        ...(count === 130 ? {result: {status: 'completed' as const, content: []}} : {})}
    }, 'worker'),
    tool(async input => { if (++running === 4) started.resolve(); await gate.promise; return {isError: input === '129', content: input === '129' ? 'Observed failure' : 'READY'} }, 'probe')]
  const clock = new TestClock()
  clock.time = Date.now()
  const fixture = await setup(bindings, undefined, clock), permissions = bindings.map(binding => binding.id)
  const machine = await hostAgentMachine(fixture, {target: 'main', permissions})
  const token = 'activity-test-token-at-least-32-characters'
  const server = new Host(machine, {entry: {target: 'main', permissions}, token,
    limits: {calls: 256, steps: 512, concurrency: 4, timeout: 60000}}, clock)
  const url = await server.listen(), api = new Api({url, token}, fetch), signal = AbortSignal.timeout(15000)
  t.after(async () => { gate.resolve(); await server.close() })
  const id = await api.startAgent(hostAgentId('main'), 'nested', signal)
  await started.promise
  const revision = machine.revision
  const live = await api.calls(id, signal)
  assert.equal(live.calls.length, 133, 'The client must fetch beyond the first 128 calls')
  // A cursor beyond the recorded calls names the valid range and what was received.
  await assert.rejects(machine.observe(id, {signal, after: 500, limit: 16}),
    /Invalid execution page: after must be an integer from 0 to 133, the number of recorded items.*received after 500 and limit 16/)
  const rows = activityRows(live.calls)
  assert.deepEqual(rows.map(row => row.call.id), live.calls.map(call => call.id), 'Activity preserves journal order across pages')
  assert.deepEqual(rows.slice(0, 3).map(({call, depth}) => [call.name, depth]),
    [['coordinator', 0], ['marker', 0], ['worker', 1]], 'A later descendant must not displace an earlier sibling')
  assert.ok(rows.slice(3).every(row => row.depth === 2), 'Nesting remains visible without grouping')
  const coordinator = live.calls.find(call => call.name === 'coordinator')!
  const worker = live.calls.find(call => call.name === 'worker')!
  assert.equal(coordinator.parentCallId, null)
  assert.equal(worker.parentCallId, coordinator.id)
  assert.equal(coordinator.status, 'running')
  assert.equal(worker.status, 'running')
  assert.ok(live.calls.filter(call => call.name === 'probe').every(call => call.parentCallId === worker.id))
  assert.ok(live.calls.some(call => call.status === 'running' && call.name === 'probe'))
  assert.ok(live.calls.some(call => call.status === 'pending'))
  assert.equal(machine.revision, revision, 'Observation cannot mutate accepted work')
  const bad = await fetch(`${url}/executions/${encodeURIComponent(id)}/calls?after=-1`, {headers: {authorization: `Bearer ${token}`}})
  assert.equal(bad.status, 400); await bad.text()
  gate.resolve()
  while (!machine.inspect(id).outcome) { signal.throwIfAborted(); await delay(10) }
  const done = await api.calls(id, signal)
  assert.equal(done.outcome?.status, 'completed')
  assert.equal(done.calls.filter(call => call.status === 'failed').length, 1)
  assert.equal(done.calls.find(call => call.status === 'failed')!.outcome!.content, 'Observed failure')
  assert.equal(new Set(done.calls.map(call => call.id)).size, 133)
  assert.deepEqual(activityRows(done.calls).map(({call, depth}) => [call.id, depth]),
    rows.map(({call, depth}) => [call.id, depth]), 'Completion and failure do not move existing rows')
  const internal = await machine.start('main', undefined, permissions, {calls: 256, steps: 512, concurrency: 4, deadline: Date.now() + 60000})
  assert.deepEqual((await api.instances(signal)).map(instance => instance.id), [id], 'Direct execution is not an opened instance')
  await machine.cancel(internal)
  assert.ok(machine.inspect(internal), 'Hidden execution remains in history')
})

test('a checkpoint outcome is shown as its reason and position, with the retained input named, not dumped', () => {
  assert.equal(outcomeText('Execution deadline reached'), 'Execution deadline reached')
  assert.equal(outcomeText({reason: 'Call allowance exhausted before inference', position: 'verify', input: {goal: 'long'}}),
    'Call allowance exhausted before inference at verify; the input is retained for continuation')
  assert.equal(outcomeText({reason: 'Execution deadline reached', position: 'agent_builder'}), 'Execution deadline reached at agent_builder')
  assert.equal(outcomeText({error: 'other'}), '{"error":"other"}')
})

test('instance activity retains every segment while execution observation stays exact', async t => {
  const chat = {...program(({state, results, messages}) => state === null
    ? {state: true, consume: [], consumeMessages: messages.map(item => item.id), calls: [{target: 'echo'}]}
    : {state, consume: results.map(item => item.id), consumeMessages: messages.map(item => item.id), calls: [], wait: true}, 'chat'),
    resume: () => null, port: {input: true, output: true, limits: {messages: 8, bytes: 1024, pending: 8}}}
  const clock = new TestClock(); clock.time = Date.now()
  const f = await setup([chat, tool(async () => ({isError: false, content: 'done'}))], undefined, clock)
  const entry = {target: 'chat', permissions: ['echo'], conversation: true as const}
  const machine = await hostAgentMachine(f, entry)
  const token = 'activity-continuation-token-at-least-32-characters'
  const host = new Host(machine, {entry, token, limits: {calls: 8, steps: 16, concurrency: 1, timeout: 60000}}, clock)
  const api = new Api({url: await host.listen(), token}, fetch), signal = AbortSignal.timeout(10000)
  t.after(() => host.close())
  const id = await api.openAgent(hostAgentId('chat'), signal)
  while (!machine.inspect(id).waitingInput) {signal.throwIfAborted(); await delay(5)}
  const original = await api.calls(id, signal, 'instances')
  assert.equal(original.calls.length, 1)
  await machine.cancel(id)
  const next = await machine.resume(id, {calls: 8, steps: 16, concurrency: 1, deadline: clock.now() + 60000})
  const idle = await api.calls(id, signal, 'instances')
  assert.deepEqual(idle.calls, original.calls)
  assert.equal(idle.outcome, null)
  await machine.send(next, {id: 'next-turn', content: 'Continue'})
  while (!machine.inspect(next).calls.length || !machine.inspect(next).waitingInput) {signal.throwIfAborted(); await delay(5)}
  const all = await api.calls(id, signal, 'instances')
  assert.equal(all.outcome, null)
  assert.equal(all.calls.length, 2)
  assert.deepEqual(all.calls[0], original.calls[0])
  assert.equal((await api.calls(next, signal)).calls.length, 1)
  assert.equal((await api.calls(id, signal)).outcome?.status, 'cancelled')
})

test('shared Activity joins imported reports and live patches across pages and instance continuations', async t => {
  let transcript = ''
  const chat = {...program(({state, messages}) => ({state: true, consume: [], calls: [], wait: true,
    consumeMessages: messages.map(message => message.id), updates: state === null ? [
      {kind: 'message' as const, content: {type: 'conversation.history', transcript: {$ref: transcript}}},
      ...Array.from({length: 130}, (_, index) => ({kind: 'message' as const, content: 'Ordinary output ' + index})),
      {kind: 'message' as const, content: {type: 'activity.report', id: 'same-native-id', title: 'Live operation', status: 'running'}},
    ] : messages.map(() => ({kind: 'message' as const, content: {type: 'activity.report', id: 'same-native-id', title: 'Live operation', status: 'completed'}})),
  }), 'chat'), resume: () => null,
    port: {input: true, output: true, limits: {messages: 512, bytes: 4_194_304, pending: 8}}}
  const clock = new TestClock(); clock.time = Date.now()
  const f = await setup([chat], undefined, clock), writer = new TranscriptWriter(f.history.retain.bind(f.history), {}, 'original-capture')
  await writer.append({role: 'activity', text: 'Imported operation', report: {type: 'activity.report', id: 'same-native-id', title: 'Imported operation', status: 'running'}})
  await writer.append({role: 'activity', nativeId: 'retained-console', text: 'Read console — pending'})
  for (let index = 0; index < 70; index++) await writer.append({role: 'assistant', text: 'x'.repeat(16384)})
  await writer.append({role: 'activity', text: 'Imported operation', report: {type: 'activity.report', id: 'same-native-id', title: 'Imported operation', status: 'completed'}})
  await writer.append({role: 'activity', nativeId: 'retained-console', text: 'completed'})
  transcript = (await writer.finish('complete')).$ref
  const entry = {target: 'chat', permissions: [], conversation: true as const}, machine = await hostAgentMachine(f, entry)
  const token = 'shared-activity-reports-token-at-least-32-characters'
  const host = new Host(machine, {entry, token, limits: {calls: 8, steps: 16, concurrency: 1, timeout: 60000}}, clock)
  const reads: string[] = [], api = new Api({url: await host.listen(), token}, async (url, options) => {
    reads.push(String(url)); return fetch(url, options)
  }), signal = AbortSignal.timeout(10000)
  t.after(() => host.close())
  const id = await api.openAgent(hostAgentId('chat'), signal)
  while (!machine.inspect(id).waitingInput) {signal.throwIfAborted(); await delay(5)}
  const reports = new ActivityReports(), refresh = async () => {for await (const _ of reports.refresh(api, id, 'instances', signal)) {}}
  let revision = machine.revision
  await refresh()
  assert.deepEqual(reports.items.map(({report}) => [report.title, report.status]), [['Imported operation', 'completed'], ['Read console', 'completed'], ['Live operation', 'running']])
  assert.equal(machine.revision, revision, 'Activity reads never dispatch work or change History')
  assert.ok(reads.filter(url => url.includes('/history')).length >= 2, 'Reports beyond the first page remain visible')
  const importedReads = reads.filter(url => url.includes('/values/')).length
  await machine.send(id, {id: 'finish-report', content: 'Finish'})
  while (machine.inspect(id).ports[id]!.records.at(-1)?.direction !== 'output') {signal.throwIfAborted(); await delay(5)}
  await refresh()
  assert.deepEqual(reports.items.map(({report}) => report.status), ['completed', 'completed', 'completed'])
  assert.equal(reads.filter(url => url.includes('/values/')).length, importedReads, 'Immutable imports are not reread on every live refresh')
  await machine.cancel(id)
  const next = await machine.resume(id, {calls: 8, steps: 16, concurrency: 1, deadline: clock.now() + 60000})
  await machine.send(next, {id: 'next-report', content: 'Continue'})
  while (!machine.inspect(next).waitingInput || machine.inspect(next).ports[next]?.records.at(-1)?.direction !== 'output') {signal.throwIfAborted(); await delay(5)}
  revision = machine.revision
  await refresh()
  assert.deepEqual(reports.items.map(({report}) => [report.title, report.status]), [['Imported operation', 'completed'], ['Read console', 'completed'], ['Live operation', 'completed'], ['Live operation', 'running']])
  assert.equal(new Set(reports.items.map(item => item.id)).size, 4, 'Identical report IDs from different execution sources never collide')
  const exact = new ActivityReports()
  for await (const _ of exact.refresh(api, next, 'executions', signal)) {}
  assert.deepEqual(exact.items.map(({report}) => [report.title, report.status]), [['Imported operation', 'completed'], ['Read console', 'completed'], ['Live operation', 'running']])
  assert.equal(machine.revision, revision)
})
