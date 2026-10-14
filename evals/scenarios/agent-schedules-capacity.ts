import assert from 'node:assert/strict'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {scenario} from '../scenario.ts'
import {backgroundAgentsFixture, backgroundPermissions} from '../../tests/fixtures/background-agents.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {readSchedules} from '../../server/observations.ts'

export default scenario({id: 'agent-schedules-capacity', version: '1', boundary: 'contract', modelMode: 'controlled',
  timeoutMs: 60000, evidenceBytes: 33554432,
  description: 'The full 64-schedule bound on isolated SQLite: idle owner waits without History churn or inference, simultaneous ordinary admissions stay unique, capacity refuses and reopen preserves receipts.',
  async run(context) {
    class ObservedClock extends SystemClock {
      time = 1000
      waits = 0
      override now() {return this.time}
      override wait(ms: number, signal?: AbortSignal) {this.waits++; return super.wait(ms, signal)}
    }
    const clock = new ObservedClock(), f = await backgroundAgentsFixture(join(context.directory, 'machine.sqlite'), clock)
    context.defer('machine', () => f.close())
    context.collect('history', async () => {await context.evidence.save('history.bundle', await f.machine.export(), 'application/json')})
    const settle = async (predicate: () => boolean | Promise<boolean>) => {
      while (!await predicate()) {context.signal.throwIfAborted(); await delay(10, undefined, {signal: context.signal})}
    }
    await f.hosting.schedules.run()
    await settle(() => clock.waits > 0)
    const idleRevision = f.machine.revision, idleWaits = clock.waits, idleStart = performance.now(), idleCPU = process.cpuUsage()
    await delay(250, undefined, {signal: context.signal})
    const idle = {elapsedMs: performance.now() - idleStart, cpuMicroseconds: process.cpuUsage(idleCPU),
      waits: clock.waits - idleWaits, commits: f.machine.revision - idleRevision, modelRequests: f.requests.length}
    assert.deepEqual({waits: idle.waits, commits: idle.commits, models: idle.modelRequests}, {waits: 0, commits: 0, models: 0})
    const agent = f.agent('inventory-monitor'), config = {name: 'Capacity', agent: agent.id, root: agent.selection!.preparation!, entry: 'monitor',
      input: {sourceKey: 'inventory', checkpointKey: 'checkpoint', minimum: 5}, start: 100000,
      missed: 'latest' as const, limits: f.limits}, source = {kind: 'host' as const, permissions: backgroundPermissions}
    for (let i = 0; i < 64; i++) await f.hosting.schedules.create({...config, name: `Inventory ${i}`}, `capacity-${i}`, source, context.signal)
    await assert.rejects(f.hosting.schedules.create(config, 'capacity-65', source, context.signal), /capacity/)
    const before = f.machine.revision, loadedWaits = clock.waits
    await delay(250, undefined, {signal: context.signal})
    assert.equal(f.machine.revision, before, 'Future intent writes no polling history')
    assert.equal(clock.waits, loadedWaits, 'No 250 ms poll for future intent')
    clock.time = 100000
    const started = performance.now(), cpu = process.cpuUsage()
    await f.hosting.schedules.tick()
    const admissionMs = performance.now() - started, schedules = readSchedules(await f.hosting.schedules.read()).items
    assert.equal(schedules.length, 64)
    const executions = schedules.map(item => item.executionId!)
    assert.equal(new Set(executions).size, 64)
    for (const id of executions) {
      const outcome = await f.machine.run(id)
      assert.deepEqual(outcome, {status: 'completed', content: {status: 'unchanged', count: null}})
      assert.equal(f.agents.instance(id).agentId, agent.id)
    }
    const load = {admissionMs, settledMs: performance.now() - started, cpuMicroseconds: process.cpuUsage(cpu), admissions: executions.length}
    await f.reopen()
    await f.hosting.schedules.tick()
    const restored = readSchedules(await f.hosting.schedules.read()).items
    assert.deepEqual(restored.map(item => item.executionId), executions)
    assert.ok(restored.every(item => item.runs === 1 && item.status === 'completed'))
    assert.equal(f.requests.length, 0)
    await context.evidence.json('result', {idle, load, restored: restored.length, modelRequests: f.requests.length,
      clock: 'Controlled wall-clock transition; actual SQLite, code runtime, Control and measured process CPU'})
  },
  graders: [{id: 'capacity', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{idle: {waits: number; commits: number}; load: {admissions: number}; restored: number; modelRequests: number}>('result')
    return {status: result.idle.waits === 0 && result.idle.commits === 0 && result.load.admissions === 64 && result.restored === 64 && result.modelRequests === 0 ? 'pass' : 'fail',
      explanation: 'Full configured capacity admits unique finite work and survives reopen. Both empty and future intent are inert between wakes. Timing is an observed local measurement, not a hard real-time or hardware qualification.',
      evidence: ['result', 'history.bundle']}
  }}],
})
