import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {backgroundAgentsFixture, backgroundPermissions} from './fixtures/background-agents.ts'
import {TestClock} from './helpers.ts'
import {readSchedules} from '../server/observations.ts'
import type {ScheduleConfiguration} from '../machine/schedules.ts'
import {fork} from 'node:child_process'
import {once} from 'node:events'

test('SIGKILL between ordinary admission and schedule acknowledgement recovers the original SQLite receipt and publication', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-schedule-crash-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const start = (mode: string) => {
    const child = fork(new URL('./fixtures/schedule-crash-process.ts', import.meta.url), [mode, join(directory, 'machine.sqlite')], {stdio: ['ignore', 'ignore', 'pipe', 'ipc']})
    let diagnostic = ''
    child.stderr!.on('data', data => {diagnostic += data})
    t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')})
    const exited = once(child, 'exit')
    const report = new Promise<any>((resolve, reject) => {
      child.once('message', resolve)
      child.once('error', reject)
      child.once('exit', (code, signal) => reject(new Error(`Schedule witness exited before its report: ${code ?? signal}\n${diagnostic}`)))
    })
    return {child, exited, report}
  }
  const first = start('start'), accepted = await first.report
  assert.equal(accepted.outcome.status, 'completed')
  assert.equal(accepted.notices.items.length, 1)
  first.child.kill('SIGKILL')
  assert.deepEqual(await first.exited, [null, 'SIGKILL'])
  const second = start('resume'), recovered = await second.report
  assert.deepEqual(await second.exited, [0, null])
  assert.equal(recovered.machineId, accepted.machineId)
  assert.equal(recovered.schedule.executionId, accepted.id)
  assert.equal(recovered.schedule.runs, 1)
  assert.equal(recovered.schedule.status, 'completed')
  assert.deepEqual(recovered.outcome, accepted.outcome)
  assert.deepEqual(recovered.notices, accepted.notices)
  assert.equal(recovered.models, 0)
  const third = start('resume')
  assert.deepEqual(await third.report, recovered, 'Another process reopen cannot re-admit or republish the accepted occurrence')
  assert.deepEqual(await third.exited, [0, null])
})

test('the shipped reflection is quiet on unchanged data across SQLite restart and publishes only its explicit decision', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-reflection-')), clock = new TestClock()
  const f = await backgroundAgentsFixture(join(directory, 'state.sqlite'), clock)
  t.after(async () => {await f.close(); await rm(directory, {recursive: true, force: true})})
  const agent = f.agent('background-reflection'), input = {sourceKey: 'notes', checkpointKey: 'reflection-checkpoint'}
  assert.ok(agent)
  const invoke = async (request: string) => {
    const id = await f.agents.start(agent.id, input, request)
    const outcome = await f.machine.run(id)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    return outcome.content as {status: string}
  }
  assert.equal((await invoke('empty')).status, 'unchanged')
  assert.equal(f.requests.length, 0)
  await f.write('notes', {text: 'Routine status update: everything is unchanged.'})
  assert.equal((await invoke('direct')).status, 'quiet')
  assert.equal(f.requests.length, 1)
  const configuration: ScheduleConfiguration = {name: 'Reflection', agent: agent.id, root: agent.selection!.preparation!, entry: 'reflect', input,
    start: 2000, interval: 1000, missed: 'latest', limits: f.limits}
  await f.hosting.schedules.create(configuration, 'reflection-timer', {kind: 'host', permissions: backgroundPermissions})
  await f.reopen()
  clock.time = 2000
  await f.hosting.schedules.tick()
  const scheduled = readSchedules(await f.hosting.schedules.read()).items[0]!
  const outcome = await f.machine.run(scheduled.executionId!)
  assert.deepEqual(outcome, {status: 'completed', content: {status: 'unchanged'}})
  assert.equal(f.requests.length, 1, 'A scheduled unchanged check adds no inference')
  assert.equal(f.agents.instance(scheduled.executionId!).agentId, agent.id)
  assert.deepEqual(await f.notifications.resource.read(AbortSignal.timeout(1000)), {items: []})
  await f.write('notes', {text: 'The review deadline is tomorrow; the final approval is still missing.'})
  clock.time = 3000
  await f.hosting.schedules.tick()
  const current = readSchedules(await f.hosting.schedules.read()).items[0]!
  assert.equal((await f.machine.run(current.executionId!)).status, 'completed')
  assert.equal(f.requests.length, 2)
  const notices = await f.notifications.resource.read(AbortSignal.timeout(1000)) as {items: unknown[]}
  assert.equal(notices.items.length, 1)
  assert.equal(f.requests[1]!.tools.length, 0, 'The reviewer only decides; authored code owns publication')
  await f.reopen()
  assert.equal((await invoke('unchanged-after-notification')).status, 'unchanged')
  assert.equal(f.requests.length, 2)
  assert.deepEqual(await f.notifications.resource.read(AbortSignal.timeout(1000)), notices)
  await f.write('reflection-checkpoint', {phase: 'notification_pending', sourceVersion: 0})
  assert.equal((await invoke('unresolved')).status, 'review_required')
  assert.equal(f.requests.length, 2, 'An uncertain prior attempt never automatically re-spends or republishes')
})

test('the shipped inventory agent is callable directly and chooses its next background wake without a model', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-inventory-')), clock = new TestClock()
  const f = await backgroundAgentsFixture(join(directory, 'state.sqlite'), clock)
  t.after(async () => {await f.close(); await rm(directory, {recursive: true, force: true})})
  const agent = f.agent('inventory-monitor'), input = {sourceKey: 'inventory', checkpointKey: 'inventory-checkpoint', minimum: 5}
  assert.ok(agent)
  await f.write('inventory', {count: 12})
  const direct = await f.agents.start(agent.id, input, 'direct')
  assert.deepEqual(await f.machine.run(direct), {status: 'completed', content: {status: 'quiet', count: 12}})
  const configuration: ScheduleConfiguration = {name: 'Inventory', agent: agent.id, root: agent.selection!.preparation!, entry: 'monitor', input: {...input, adaptive: true},
    start: 2000, missed: 'latest', maxRuns: 2, limits: f.limits}
  await f.hosting.schedules.create(configuration, 'inventory-timer', {kind: 'host', permissions: backgroundPermissions})
  await f.write('inventory', {count: 2})
  clock.time = 2000
  await f.hosting.schedules.tick()
  const admitted = readSchedules(await f.hosting.schedules.read()).items[0]!
  assert.equal((await f.machine.run(admitted.executionId!)).status, 'completed')
  const next = readSchedules(await f.hosting.schedules.read()).items[0]!
  assert.equal(next.next, 62000)
  assert.equal(next.runs, 1)
  assert.equal(next.configuration.maxRuns, 2)
  assert.equal(f.requests.length, 0)
  await f.reopen()
  clock.time = next.next
  await f.hosting.schedules.tick()
  const final = readSchedules(await f.hosting.schedules.read()).items[0]!
  assert.deepEqual(await f.machine.run(final.executionId!), {status: 'completed', content: {status: 'unchanged', count: 2}})
  assert.equal(readSchedules(await f.hosting.schedules.read()).items[0]!.status, 'completed')
  assert.equal((await f.notifications.resource.read(AbortSignal.timeout(1000)) as {items: unknown[]}).items.length, 1)
  assert.equal(f.requests.length, 0)
})
