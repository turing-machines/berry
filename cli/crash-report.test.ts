import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {ApiError} from '../adapters/http/problem.ts'
import {InvalidCallInput} from '../runtime/linking/invalid-call-input.ts'
import {SessionRefused} from '../runtime/control/session-refused.ts'
import {logError, logSource, parseLog} from '../utils/log.ts'
import {classifyCrash, formatCrashReport, readRecentCrashLogs, reportSessionFailure} from './crash-report.ts'
import {TerminalExitError} from '../sdk/node/index.ts'

function record(seq: number, scope: string, name: string, severityText: 'warn' | 'error' | 'fatal' | 'info', attributes: Record<string, unknown>, timestamp = '2026-12-01T22:59:38.900Z') {
  const severityNumber = {info: 9, warn: 13, error: 17, fatal: 21}[severityText]
  return JSON.stringify({schemaVersion: 1, timestamp, severityText, severityNumber, scope, name, sequence: seq, attributes})
}

test('crash report correlates session provider failure without printing a dead volatile read command', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-crash-report-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const logPath = join(dir, 'host.log')
  const sessionId = 'sha256:abb883eba15a20fae2f7c325953216a2a450e2bce2483311aacba81f0b3cdccb'
  const otherId = 'sha256:1111111111111111111111111111111111111111111111111111111111111111'
  await writeFile(logPath, [
    record(1, 'openrouter.generation', 'generation.unresolved', 'warn', {rootId: otherId, outcome: 'unknown', reason: 'idle_timeout'}),
    record(2, 'openrouter.generation', 'generation.unresolved', 'warn', {
      rootId: sessionId, callId: sessionId + '/call/49', targetId: 'openrouter/deepseek-v4.1-flash-1017-stream',
      outcome: 'unknown', phase: 'receive', reason: 'transport_interrupted', errorType: 'TypeError', errorCode: 'UND_ERR_SOCKET',
    }),
    record(3, 'call', 'call.outcome', 'warn', {rootId: sessionId, callId: sessionId + '/call/49', outcome: 'unknown', durationMs: 135420}),
    record(4, 'control', 'session.released', 'info', {rootId: sessionId, active: 0}),
  ].join('\n') + '\n')

  const records = await readRecentCrashLogs(logPath, sessionId, Date.parse('2026-12-01T22:59:40.000Z'))
  assert.equal(records.length, 3, 'Only records for the crashed session should be included')
  assert.equal(classifyCrash(new Error('Terminal view exited: 1'), records), 'provider')

  const report = formatCrashReport({
    error: new Error('Terminal view exited: 1'), sessionId, persist: false, inspectable: false, runtime: 'local', logPath,
  }, records)
  assert.match(report, /Domain\s+provider/)
  assert.match(report, /Session\s+abb883eba15a \(volatile · released\)/)
  assert.match(report, /reason=transport_interrupted/)
  assert.match(report, /error=TypeError\(UND_ERR_SOCKET\)/)
  assert.match(report, /duration=135\.4s/)
  assert.ok(!report.includes('berry session read'), 'Released volatile sessions must not print a dead session read command')
})

test('crash report classifies runtime.crash fatal events and includes inspect command for durable sessions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-crash-fatal-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const logPath = join(dir, 'host.log')
  const sessionId = 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  await writeFile(logPath, record(1, 'cli', 'runtime.crash', 'fatal', {
    phase: 'serving', reason: 'uncaught_exception', processId: 1234, rssBytes: 134217728, errorType: 'Error',
  }, '2026-12-01T23:00:00.000Z') + '\n')

  const records = await readRecentCrashLogs(logPath, sessionId, Date.parse('2026-12-01T23:00:05.000Z'))
  assert.equal(records.length, 1)
  assert.equal(classifyCrash(new Error('Connection closed'), records), 'runtime')
  const report = formatCrashReport({
    error: new Error('Connection closed'), sessionId, persist: true, inspectable: true, sessionStatus: 'failed', runtime: 'local', logPath,
  }, records)
  assert.match(report, /Domain\s+runtime/)
  assert.match(report, /rss=128MiB/)
  assert.match(report, /Inspect\s+berry session read bbbbbbbbbbbb/)
})

test('logError preserves Berry domain error classes, protocol reasons and Berry module stack frames without private paths', () => {
  const inputError = new InvalidCallInput('Invalid call input (access): data must NOT have additional properties')
  const fields = logError(inputError)
  assert.equal(fields.errorType, 'InvalidCallInput')
  assert.equal(fields.reason, 'INVALID_CALL_INPUT')
  assert.match(String(fields['exception.stacktrace']), /InvalidCallInput\n/)

  const refused = SessionRefused.finished('failed')
  assert.equal(logError(refused).errorType, 'SessionRefused')
  assert.equal(logError(refused).reason, 'SESSION_FINISHED')

  const pkgFrame = logSource('/home/operator/.local/share/berry/cli/10213/node_modules/@berry/cli/runtime/control/call/suspension.js', 105, 31)
  assert.deepEqual(pkgFrame, {sourceId: 'berry:runtime/control/call/suspension.js', sourceLine: 105, sourceColumn: 31})
  assert.deepEqual(logSource('/home/operator/private-repo/secret.ts', 12, 3), {})

  const trace = 'InvalidCallInput\n    at berry:runtime/control/call/child-access.ts:97:12\n    at berry:runtime/control/call/suspension.ts:105:31'
  const line = record(1, 'call', 'call.failed', 'error', {
    artifactId: 'build-10213-8fe024288b7f', phase: 'execute', operation: 'call.start',
    errorType: 'InvalidCallInput', reason: 'INVALID_CALL_INPUT', 'exception.stacktrace': trace,
  })
  assert.ok(parseLog(line), 'Berry module stack frames and domain error types must satisfy parseLog')
})

test('reportSessionFailure unifies terminal crash reports, build skew, active TUI crashes and clean stops', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-crash-unified-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const logPath = join(dir, 'host.log')
  const sessionId = 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
  const trace = 'InvalidCallInput\n    at berry:runtime/control/call/child-access.ts:97:12'
  await writeFile(logPath, [
    record(1, 'call', 'call.failed', 'error', {
      artifactId: 'build-10213-8fe024288b7f', rootId: sessionId, callId: sessionId + '/call/1',
      phase: 'execute', operation: 'call.start', errorType: 'InvalidCallInput', reason: 'INVALID_CALL_INPUT',
      'exception.stacktrace': trace,
    }),
    record(2, 'control', 'session.released', 'info', {artifactId: 'build-10213-8fe024288b7f', rootId: sessionId}),
  ].join('\n') + '\n')

  const captureStderr = async (work: () => Promise<void>) => {
    const lines: string[] = []
    const origError = console.error
    const origCode = process.exitCode
    process.exitCode = undefined
    console.error = (...args: unknown[]) => {lines.push(args.map(String).join(' '))}
    try {
      await work()
      return {text: lines.join('\n'), exitCode: process.exitCode}
    } finally {
      console.error = origError
      process.exitCode = origCode
    }
  }
  const absentApi = {async readSession() {throw new ApiError({domain: 'runtime', code: 'absent', reason: 'SESSION_NOT_FOUND'})}}

  // 1. Session crash surfaced via clean non-zero terminal exit reports runtime build skew, events & stack without fake cause.
  const crashed = await captureStderr(() => reportSessionFailure({
    error: new TerminalExitError(1), api: absentApi, sessionId, persist: false,
    runtime: 'local', cliArtifact: 'source', logPath,
  }))
  assert.equal(crashed.exitCode, 1)
  assert.match(crashed.text, /Runtime\s+local \(build-10213-8fe024288b7f · CLI source\)/)
  assert.match(crashed.text, /op=call\.start reason=INVALID_CALL_INPUT error=InvalidCallInput/)
  assert.match(crashed.text, /berry:runtime\/control\/call\/child-access\.ts:97:12/)
  assert.doesNotMatch(crashed.text, /Terminal view exited|berry session read/)

  // 2. Active session whose TUI crashed still reports the TUI exit and inspect hint.
  const activeApi = {async readSession() {return {status: 'waiting-for-input', persist: false, call: {outcome: null}} as never}}
  const tuiCrash = await captureStderr(() => reportSessionFailure({
    error: new TerminalExitError(1), api: activeApi, sessionId: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    persist: false, runtime: 'local', cliArtifact: 'source', logPath,
  }))
  assert.equal(tuiCrash.exitCode, 1)
  assert.match(tuiCrash.text, /Cause\s+Terminal view exited: 1/)
  assert.match(tuiCrash.text, /Inspect\s+berry session read dddddddddddd/)

  // 3. Cleanly stopped volatile terminal session (only session.released, zero errors) emits no crash report.
  const cleanId = 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  await writeFile(logPath, record(1, 'control', 'session.released', 'info', {rootId: cleanId}) + '\n')
  const stopped = await captureStderr(() => reportSessionFailure({
    error: new TerminalExitError(null, 15), api: absentApi, sessionId: cleanId, persist: false,
    runtime: 'local', cliArtifact: 'source', logPath,
  }))
  assert.equal(stopped.text, '')
  assert.equal(stopped.exitCode, undefined)
  const crashedAfterRelease = await captureStderr(() => reportSessionFailure({
    error: new TerminalExitError(7), api: absentApi, sessionId: cleanId, runtime: 'local', logPath,
  }))
  assert.equal(crashedAfterRelease.exitCode, 7)
  assert.match(crashedAfterRelease.text, /Crash report/)
  assert.match(crashedAfterRelease.text, /Terminal view exited: 7/)

  // 4. Non-terminal volatile outcome failure never prints a dead berry session read hint.
  const volatileFailed = await captureStderr(() => reportSessionFailure({
    error: new Error('Agent execution failed. boom'), sessionId: cleanId, persist: false, outcomeStatus: 'failed',
    runtime: 'local', cliArtifact: 'source', logPath,
  }))
  assert.equal(volatileFailed.exitCode, 1)
  assert.match(volatileFailed.text, /Session\s+eeeeeeeeeeee \(volatile · failed\)/)
  assert.doesNotMatch(volatileFailed.text, /berry session read/)

  // 5. Session state refusals (e.g. opening a finished session) use operator guidance instead of a crash box.
  const finishedRefusal = await captureStderr(() => reportSessionFailure({
    error: new ApiError({domain: 'runtime', code: 'conflict', reason: 'SESSION_FINISHED', message: 'This session has finished.'}),
    sessionId: cleanId, persist: true, runtime: 'local', cliArtifact: 'source', logPath,
  }))
  assert.equal(finishedRefusal.exitCode, 1)
  assert.doesNotMatch(finishedRefusal.text, /Crash report/)
  assert.match(finishedRefusal.text, /Start a new session/)

  let reads = 0
  const denied = await captureStderr(() => reportSessionFailure({
    error: new ApiError({domain: 'runtime', code: 'authority', reason: 'AUTHORITY', status: 401, message: 'Invalid runtime credential'}),
    sessionId, api: {async readSession() {reads++; return activeApi.readSession()}}, runtime: 'local', logPath,
  }))
  assert.equal(denied.exitCode, 1)
  assert.equal(denied.text, 'Invalid runtime credential')
  assert.equal(reads, 0)

  const unavailable = await captureStderr(() => reportSessionFailure({
    error: new ApiError({domain: 'runtime', code: 'internal', reason: 'INTERNAL', status: 500}),
    api: {async readSession() {throw new ApiError({domain: 'runtime', code: 'absent', reason: 'ABSENT', status: 404})}},
    sessionId, runtime: 'local',
  }))
  assert.match(unavailable.text, /Domain\s+runtime/)
  assert.match(unavailable.text, /volatile · unreachable/)
  assert.match(unavailable.text, /Inspect\s+berry session read cccccccccccc/)
})

test('crash report scopes events to the current activation and classifies unreachable or stopped runtimes accurately', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-crash-shutdown-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const logPath = join(dir, 'host.log')
  const sessionId = 'sha256:d6d1da2b6d1a64e6310c6bbf6a7ebcd1cb82e04b005094e5843280f3ef071451'
  await writeFile(logPath, [
    record(1, 'control', 'session.released', 'info', {rootId: sessionId}, '2026-12-08T04:11:26.071Z'),
    record(2, 'control', 'session.restored', 'info', {rootId: sessionId}, '2026-12-08T04:28:35.637Z'),
    record(3, 'storage.sqlite', 'worker.failed', 'warn', {
      rootId: sessionId, callId: sessionId + '/call/112', targetId: 'session_send', outcome: 'refused',
      reason: 'HISTORY_EXPIRED', errorType: 'HistoryExpired', 'exception.stacktrace': 'HistoryExpired\n    at berry:adapters/storage/sqlite.ts:67:72',
    }, '2026-12-08T04:28:41.677Z'),
    record(4, 'control', 'control.closing', 'info', {active: 1}, '2026-12-08T04:29:26.290Z'),
    record(5, 'control', 'session.released', 'info', {rootId: sessionId, active: 0}, '2026-12-08T04:29:26.350Z'),
    record(6, 'process', 'process.stopped', 'info', {exitCode: 0}, '2026-12-08T04:29:26.365Z'),
  ].join('\n') + '\n')

  const records = await readRecentCrashLogs(logPath, sessionId, Date.parse('2026-12-08T04:29:27.000Z'))
  assert.ok(!records.some(r => r.timestamp === '2026-12-08T04:11:26.071Z'), 'Previous activation events must be excluded')
  assert.ok(records.some(r => r.name === 'control.closing'))
  assert.ok(records.some(r => r.name === 'process.stopped'))

  const stoppedReport = formatCrashReport({
    error: new TerminalExitError(1), cause: 'fetch failed', sessionId, persist: true, inspectable: true,
    sessionStatus: 'unreachable', runtime: 'local', logPath,
  }, records)
  assert.match(stoppedReport, /Domain\s+runtime/)
  assert.match(stoppedReport, /Cause\s+Local runtime stopped/)
  assert.doesNotMatch(stoppedReport, /Stack\s+HistoryExpired/)

  // Without runtime shutdown events, an unreachable runtime classifies as transport without historical warn stacks.
  const transportOnly = records.filter(r => r.name !== 'control.closing' && r.name !== 'process.stopped')
  const transportReport = formatCrashReport({
    error: new TerminalExitError(1), cause: 'fetch failed', sessionId, persist: true, inspectable: true,
    sessionStatus: 'unreachable', runtime: 'local', logPath,
  }, transportOnly)
  assert.match(transportReport, /Domain\s+transport/)
  assert.doesNotMatch(transportReport, /Stack\s+HistoryExpired/)
})
