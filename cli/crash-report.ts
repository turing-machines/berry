import {open} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {outcomeMessage} from '../adapters/content/session-result.ts'
import {problemOf} from '../adapters/http/problem.ts'
import {problemStatus} from '../adapters/http/problem-body.ts'
import {activeSessionStatuses, TerminalExitError, type Berry} from '../sdk/node/index.ts'
import {displaySessionId, sessionInactive} from '../sdk/client/session-control.ts'
import {parseLog, type LogRecord} from '../utils/log.ts'
import {UsageError} from './arguments.ts'
import {cliNotice, reportFailure, sessionCommand} from './output.ts'

const tailBytes = 262144
const recentCrashMs = 30000
const maxEvents = 8

export type CrashDomain = 'runtime' | 'provider' | 'transport' | 'agent'

export type CrashReportInput = Readonly<{
  error: unknown
  cause?: string | undefined
  sessionId?: string
  persist?: boolean
  inspectable?: boolean
  sessionStatus?: string
  runtime?: string
  cliArtifact?: string
  logPath?: string
  now?: number
}>

export type SessionFailureContext = Readonly<{
  error: unknown
  api?: Pick<Berry, 'readSession'>
  sessionId?: string
  persist?: boolean
  outcomeStatus?: string
  runtime: string
  cliArtifact?: string
  logPath?: string
  json?: boolean
  requestId?: string
}>

const runtimeEvents = new Set(['runtime.crash', 'runtime.failed', 'coordinator.failed', 'control.closing', 'process.stopped'])
const runtimeShutdownEvents = new Set(['control.closing', 'process.stopped'])

export async function readRecentCrashLogs(logPath: string, sessionId?: string, now = Date.now()): Promise<readonly LogRecord[]> {
  let handle
  try {handle = await open(logPath, 'r')} catch {return []}
  try {
    const {size} = await handle.stat()
    const length = Math.min(size, tailBytes)
    if (!length) return []
    const buffer = Buffer.allocUnsafe(length)
    await handle.read(buffer, 0, length, size - length)
    let text = buffer.toString('utf8')
    if (size > tailBytes) {
      const nl = text.indexOf('\n')
      text = nl < 0 ? '' : text.slice(nl + 1)
    }
    const matched: {index: number; kind: 'runtime' | 'session'; record: LogRecord}[] = []
    let index = 0
    let sessionStart = -1
    for (const line of text.split('\n')) {
      if (!line) continue
      const record = parseLog(line)
      if (!record) continue
      const a = record.attributes
      const forSession = sessionId !== undefined && a.rootId === sessionId
      if (forSession && (record.name === 'session.opened' || record.name === 'session.restored')) {
        sessionStart = index
      } else if (runtimeEvents.has(record.name) && Math.abs(now - Date.parse(record.timestamp)) <= recentCrashMs) {
        matched.push({index, kind: 'runtime', record})
      } else if (forSession && (record.severityNumber >= 13 || record.name === 'session.released')) {
        matched.push({index, kind: 'session', record})
      }
      index++
    }
    return matched
      .filter(entry => entry.kind === 'runtime' || entry.index > sessionStart)
      .slice(-maxEvents)
      .map(entry => entry.record)
  } finally {await handle.close()}
}

export function classifyCrash(error: unknown, records: readonly LogRecord[], sessionStatus?: string): CrashDomain {
  const {domain} = problemOf(error)
  if (domain === 'runtime') return domain
  for (const r of records) {
    if (runtimeEvents.has(r.name)) return 'runtime'
    if (r.name === 'http.handler-failed' && (r.attributes.statusCode ?? 0) >= 500) return 'runtime'
  }
  if (sessionStatus === 'unreachable' || domain === 'transport') return 'transport'
  for (const r of records) {
    if (r.scope.endsWith('.generation') || r.name.startsWith('generation.')) return 'provider'
  }
  return 'agent'
}

function formatRecord(record: LogRecord): string {
  const a = record.attributes
  const time = record.timestamp.slice(11, 23)
  const parts: string[] = []
  if (a.callId) parts.push(a.callId.replace(/^sha256:[a-f0-9]+\//, ''))
  if (a.targetId) parts.push('target=' + a.targetId.replace(/^package\/sha256:[a-f0-9]+\/sha256:/, 'pkg:'))
  if (a.outcome) parts.push('outcome=' + a.outcome)
  if (a.phase) parts.push('phase=' + a.phase)
  if (a.operation) parts.push('op=' + a.operation)
  if (a.reason) parts.push('reason=' + a.reason)
  if (a.errorType) parts.push('error=' + a.errorType + (a.errorCode ? '(' + a.errorCode + ')' : ''))
  else if (a.errorCode) parts.push('code=' + a.errorCode)
  if (a.statusCode !== undefined) parts.push('http=' + a.statusCode)
  if (a.exitCode !== undefined) parts.push('exit=' + a.exitCode)
  if (a.durationMs !== undefined) parts.push('duration=' + (a.durationMs >= 1000 ? (a.durationMs / 1000).toFixed(1) + 's' : Math.round(a.durationMs) + 'ms'))
  if (a.rssBytes !== undefined) parts.push('rss=' + Math.round(a.rssBytes / 1048576) + 'MiB')
  const suffix = parts.length ? ' [' + parts.join(' ') + ']' : ''
  return `${time} ${record.severityText.padEnd(5)} ${record.scope} · ${record.name}${suffix}`
}

export function formatCrashReport(input: CrashReportInput, records: readonly LogRecord[]): string {
  const domain = classifyCrash(input.error, records, input.sessionStatus)
  const runtimeStopped = records.some(r => runtimeShutdownEvents.has(r.name))
  const runtimeArtifact = records.findLast(r => r.attributes.artifactId)?.attributes.artifactId
  const lines = ['── Crash report ──────────────────────────────────────']
  lines.push(`Domain    ${domain}`)
  if (input.runtime) {
    const version = runtimeArtifact && input.cliArtifact && runtimeArtifact !== input.cliArtifact
      ? ` (${runtimeArtifact} · CLI ${input.cliArtifact})`
      : runtimeArtifact ? ` (${runtimeArtifact})` : ''
    lines.push(`Runtime   ${input.runtime}${version}`)
  }
  if (input.sessionId) {
    const mode = input.persist ? 'persisted' : 'volatile'
    const state = input.sessionStatus ?? (input.inspectable ? 'active' : 'released')
    lines.push(`Session   ${displaySessionId(input.sessionId)} (${mode} · ${state})`)
  }
  const rawCause = 'cause' in input ? input.cause : cliNotice(input.error)
  const cause = input.sessionStatus === 'unreachable' && runtimeStopped ? 'Local runtime stopped' : rawCause
  if (cause) lines.push(`Cause     ${cause}`)
  if (records.length) {
    lines.push(`Events    ${formatRecord(records[0]!)}`)
    for (let i = 1; i < records.length; i++) lines.push(`          ${formatRecord(records[i]!)}`)
  }
  const suppressHistoricalStack = domain === 'transport' || (input.sessionStatus === 'unreachable' && runtimeStopped)
  const stack = suppressHistoricalStack ? undefined
    : (records.findLast(r => r.severityNumber >= 17 && r.attributes['exception.stacktrace'])
      ?? records.findLast(r => r.attributes['exception.stacktrace']))?.attributes['exception.stacktrace']
  if (stack) {
    const frameLines = stack.split('\n').slice(0, 6)
    lines.push(`Stack     ${frameLines[0]}`)
    for (let i = 1; i < frameLines.length; i++) lines.push(`          ${frameLines[i]}`)
  }
  if (input.inspectable && input.sessionId) lines.push(`Inspect   ${sessionCommand('read', input.sessionId)}`)
  if (input.logPath) lines.push(`Log       ${input.logPath}`)
  lines.push('──────────────────────────────────────────────────────')
  return lines.join('\n')
}

export async function reportSessionFailure(context: SessionFailureContext): Promise<void> {
  const {error, api, sessionId, outcomeStatus, runtime, cliArtifact, logPath, json, requestId} = context
  const problem = problemOf(error)
  if (problem.domain === 'runtime' && (problem.status ?? problemStatus[problem.code]) < 500) return reportFailure(error)
  const aborted = error instanceof DOMException && error.name === 'AbortError'
  let persist = context.persist ?? false
  let sessionStatus = outcomeStatus
  let outcomeCause: string | undefined
  let absent = false
  if (sessionId && outcomeStatus === undefined && api) {
    try {
      const view = await api.readSession(sessionId, AbortSignal.timeout(1000))
      sessionStatus = view.status
      persist ||= view.persist
      if (view.call.outcome && view.call.outcome.status !== 'completed') outcomeCause = outcomeMessage(view.call.outcome.value)
    } catch (readError) {
      // Only an explicit runtime absence proves a volatile session was released.
      // Transport or server failures leave the accepted session's state uncertain.
      if (sessionInactive(readError)) absent = true
      else sessionStatus = 'unreachable'
    }
  }
  const finished = sessionStatus !== undefined && !activeSessionStatuses.some(status => status === sessionStatus) && sessionStatus !== 'unreachable'
  const inspectable = persist || (!absent && !finished)
  const reportable = !aborted && !json && !(error instanceof UsageError)
  let records: readonly LogRecord[] = []
  if (reportable && logPath) {
    records = await readRecentCrashLogs(logPath, sessionId)
    if (!records.length && sessionId) {
      await delay(50)
      records = await readRecentCrashLogs(logPath, sessionId)
    }
  }
  if (reportable && (sessionId || records.length)) {
    const hasDiagnostic = records.some(r => r.severityNumber >= 13)
    const failedStatus = sessionStatus !== undefined && ['failed', 'unknown', 'deadline'].includes(sessionStatus)
    if (error instanceof TerminalExitError && (error.signal === 'SIGTERM' || error.signal === 15) && !hasDiagnostic
      && (sessionStatus === 'cancelled' || sessionStatus === 'completed' || absent && records.some(r => r.name === 'session.released'))) return
    process.exitCode = error instanceof TerminalExitError ? (error.exitCode || 1) : process.exitCode || 1
    const sessionFailed = failedStatus || hasDiagnostic
    const cause = error instanceof TerminalExitError
      ? (outcomeCause ?? (sessionFailed ? undefined : error.message))
      : cliNotice(error)
    console.error(formatCrashReport({
      error, cause, ...(sessionId && {sessionId}), persist, inspectable,
      ...(sessionStatus && {sessionStatus}), runtime, ...(cliArtifact && {cliArtifact}), ...(logPath && {logPath}),
    }, records))
    return
  }
  reportFailure(error, !sessionId && !finished && requestId ? '--request-id ' + requestId : undefined,
    sessionId && !finished && inspectable ? sessionCommand('read', sessionId) : undefined)
}
