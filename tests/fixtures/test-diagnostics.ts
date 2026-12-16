import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {SystemClock} from '../../adapters/clock/system.ts'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {History} from '../../runtime/history/history.ts'
import {assembleControl} from '../../runtime/runtime.ts'
import {testLog} from '../diagnostics.ts'

test('retained diagnostic witness', async t => {
  const log = testLog()
  const resources = new AsyncDisposableStack()
  t.after(() => resources.disposeAsync())
  const directory = await mkdtemp(join(tmpdir(), 'berry-diagnostic-state-'))
  resources.defer(() => rm(directory, {recursive: true, force: true}))
  const store = await SQLiteStore.open(join(directory, 'history.db'), {entries: 32, valueBytes: 65536, pending: 8, timeoutMs: 5000})
  resources.defer(() => store.close())
  const runtime = assembleControl({id: 'diagnostics', log, identify: randomUUID, clock: new SystemClock(),
    history: new History('diagnostics', store, store.limits, log),
    limits: {sessions: 1, calls: 2, receipts: 8, dispatches: 1, cleanupMs: 100, valueBytes: 8192, io: {messages: 1, bytes: 1024}},
    bindings: [{id: 'echo', body: null, executor: {async execute(ctx) {return {status: 'completed', value: ctx.input}}, async release() {}}}]})
  resources.defer(async () => {await runtime.close()})
  const {attachment} = await runtime.start('echo', 'private-test-payload', {id: 'witness', persist: true, permissions: ['echo'], deadline: Date.now() + 5000})
  assert.equal((await attachment!.done).thread.call.outcome?.value, 'private-test-payload')
  if (process.env.BERRY_DIAGNOSTIC_WITNESS === 'fail') throw Object.assign(new assert.AssertionError({
    message: 'Deliberate assertion failure for diagnostic retention',
  }), {
    cause: Object.assign(new Error('Original disk failure: ' + process.env.BERRY_DIAGNOSTIC_SECRET), {code: 'EIO'}),
  })
})
