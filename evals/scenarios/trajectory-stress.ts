import {fileURLToPath} from 'node:url'
import {ProcessDriver} from '../drivers/process.ts'
import type {Reference} from '../../machine/memory/memory.ts'
import assert from 'node:assert/strict'
import {readFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {scenario} from '../scenario.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../machine/history/history.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {type Json} from '../../machine/memory/value.ts'
import {readRequest} from '../../machine/models/request.ts'
import {readTrajectory} from '../../machine/context/trajectory.ts'
import {Reset} from '../../composition/reset.ts'
import {Host} from '../../composition/host.ts'
import {Machine} from '../../machine/machine.ts'
import {Api} from '../../clients/shared/api.ts'

type Result = {records: number; turns: number; values: number; databaseBytes: number; logicalRequestBytes: number;
  seedMs: number; historyMs: number; replayMs: number; windowMs: number; resetMs: number; correct: boolean}

export default scenario({
  id: 'trajectory-stress', version: '1', description: 'Restore and reset retained model trajectories and exact shared request documents.',
  boundary: 'contract', modelMode: 'controlled', timeoutMs: 1800000, evidenceBytes: 1073741824,
  async run(trial) {
    const requested = Number(trial.input.records ?? 10000)
    assert.ok(Number.isSafeInteger(requested) && requested >= 100 && requested <= 100000)
    const directory = join(trial.directory, 'subject'), path = join(directory, 'machine.sqlite')
    const seeding = await ProcessDriver.start(trial, 'seed', process.execPath,
      [fileURLToPath(new URL('../fixtures/trajectory-seed.ts', import.meta.url)), directory, String(requested)])
    const exit = await seeding.wait(trial.signal)
    assert.equal(exit.code, 0, 'Fixture construction must finish before measuring the restored owner')
    const {records, turns, values, seedMs, logicalRequestBytes, root, lastRequest, expectedRequest} = JSON.parse(
      await readFile(join(directory, 'seed.json'), 'utf8')) as {records: number; turns: number; values: number; seedMs: number;
        logicalRequestBytes: number; root: Reference; lastRequest: string; expectedRequest: Json}
    await trial.evidence.json('seeded', {records, turns, values, seedMs})
    assert.equal(turns, Math.ceil(requested / 5))
    assert.equal(records, turns * 5 + 3)
    const id = 'trajectory', outcome = {status: 'completed', content: 'All fixture decisions are complete.'}
    const opening = performance.now(), opened = await History.open(new FileStore(path), () => {throw new Error('Lost fixture identity')}, {log: trial.log})
    const historyMs = performance.now() - opening, replaying = performance.now()
    await trial.evidence.json('opened', {historyMs})
    const clock = new SystemClock(), control = await Control.open(opened, new Bindings([]), clock, 1, trial.log)
    const replayMs = performance.now() - replaying
    await trial.evidence.json('replayed', {replayMs})
    trial.defer('close subject', () => control.close())
    assert.equal(control.view(id).calls.length, turns)
    assert.deepEqual(control.view(id).outcome, outcome)
    await control.pump()
    assert.equal(control.revision, records)
    const selecting = performance.now()
    const selected = await readTrajectory(root, {get: ref => control.value(ref)})
    const windowMs = performance.now() - selecting
    assert.equal(selected.context.turns.length, Math.min(8, turns))
    assert.equal(selected.trajectory.length, turns)
    assert.deepEqual(await readRequest(await control.value(lastRequest), {get: ref => control.value(ref)}), expectedRequest)
    const full = await readTrajectory(root, {get: ref => control.value(ref)}, true)
    assert.equal(full.context.turns.length, turns)
    assert.equal(full.context.turns[0]!.id, 'call-0')
    await trial.evidence.json('verified', {windowMs})
    await trial.evidence.save('history', opened.exportStream(undefined, {bytes: 1000000000, values: 2000000}), 'application/vnd.berry.bundle')
    const databaseBytes = (await stat(path)).size, reset = new Reset(directory)
    const host = new Host(new Machine(control), {token: 'trajectory-stress-isolated-owner-token', limits: {calls: 1, steps: 1, concurrency: 1, timeout: 60000}},
      clock, [], () => reset.request(control.machineId, control.generation), undefined, trial.log)
    trial.defer('close host', () => host.close())
    const api = new Api({url: await host.listen(), token: 'trajectory-stress-isolated-owner-token'}, fetch, undefined, trial.log)
    const resetting = performance.now()
    await api.reset(0, trial.signal)
    await host.closed
    await reset.complete()
    const empty = await History.open(new FileStore(path), () => {throw new Error('Reset lost identity')}, {log: trial.log})
    try {
      assert.equal(empty.machineId, 'trajectory-stress')
      assert.equal(empty.generation, records)
      assert.equal(empty.has(root.$ref), false)
      await assert.rejects(stat(join(directory, 'workspace', 'owned.txt')), {code: 'ENOENT'})
    } finally {await empty.close()}
    const result: Result = {records, turns, values, databaseBytes, logicalRequestBytes, seedMs, historyMs, replayMs, windowMs,
      resetMs: performance.now() - resetting, correct: true}
    await trial.evidence.json('result', result)
    console.log(JSON.stringify(result))
  },
  graders: [{id: 'trajectory', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Result>('result')
    return {status: result.correct && result.historyMs + result.replayMs < 30000 && result.resetMs < 30000
      && result.databaseBytes < result.turns * 24576 + 1000000 ? 'pass' : 'fail',
      explanation: 'Complete retained exchanges and exact adapter requests survive reopening; the selected window stays bounded and HTTP reset preserves machine identity. Storage has a per-turn bound; opening and reset each have a 30 second local ceiling. Controlled fixture construction is not a live-model quality or append-throughput test.',
      evidence: ['history', 'result'], metrics: {...result, correct: Number(result.correct)}}
  }}],
})
