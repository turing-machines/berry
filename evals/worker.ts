import {mkdir, readFile, appendFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {credentials, Evidence, Redactor, writeJson} from './evidence.ts'
import {assess} from './report.ts'
import {scenario} from './scenario.ts'
import type {TrialReport} from './runner.ts'
import {trajectoryGrader} from './graders/trajectory.ts'
import {nightlyConnections} from './profile.ts'
import {Diagnostics, collectLogs} from './diagnostics.ts'
import {logError} from '../utils/log.ts'

const directory = process.argv[2]!
const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
const redactor = new Redactor(credentials(process.env))
const diagnostics = new Diagnostics(join(directory, 'logs/worker.jsonl'), manifest.logLevel ?? 'debug')
let logging = true
const errors: {phase: string; message: string}[] = []
const log = async (phase: string, error?: unknown) => {
  if (logging) diagnostics.log.scope('evaluation').emit(error === undefined ? 'info' : 'error', 'evaluation.phase',
    {phase: phase.split(':')[0], ...(error === undefined ? {} : logError(error))})
  if (phase === 'collecting') process.send?.({phase})
  const record = {at: new Date().toISOString(), phase, ...(error === undefined ? {} : {message: redactor.error(error)})}
  if (error !== undefined) errors.push({phase, message: record.message!})
  await appendFile(join(directory, 'lifecycle.jsonl'), JSON.stringify(record) + '\n', {mode: 0o600})
}
const controller = new AbortController()
const abort = () => controller.abort(new Error('Evaluation interrupted'))
process.on('message', message => {if (message && typeof message === 'object' && 'type' in message && message.type === 'cancel') abort()})
process.once('SIGTERM', abort); process.once('SIGINT', abort)
// Desktop observers have no Linux PID namespace. Loss of the exact fork parent
// must still close their process pipes so each Windows Job Object loses its
// lifetime owner. Retain incomplete files; do not invent a finalized report.
process.once('disconnect', () => process.exit(125))
let report: TrialReport, timer: ReturnType<typeof setTimeout> | undefined
try {
  const definition = scenario((await import(pathToFileURL(join(manifest.source.directory, manifest.scenario)).href)).default)
  const graders = manifest.executionProfile?.models === 'configured' && definition.modelMode === 'live' ? definition.graders.map(grader => grader.id === 'trajectory'
    ? trajectoryGrader(definition.boundary === 'desktop' ? 'desktop/history.bundle' : 'history.bundle', nightlyConnections) : grader) : definition.graders
  const timeoutMs = Math.min(manifest.timeoutMs, definition.timeoutMs)
  const assessmentTimeoutMs = definition.assessmentTimeoutMs ?? 30000
  process.send?.({timeoutMs, assessmentTimeoutMs})
  const deadline = Date.parse(manifest.started) + timeoutMs
  timer = setTimeout(() => controller.abort(new Error('Trial deadline exceeded')), Math.max(1, deadline - Date.now()))
  if (manifest.reassess) {
    const assessment = await assess(manifest.reassess, graders, manifest.source.hash, controller.signal, redactor)
    report = {id: manifest.id, variant: manifest.variant, status: assessment.status, elapsedMs: Date.now() - Date.parse(manifest.started), assessment, errors}
  } else {
    const evidence = new Evidence(join(directory, 'evidence'), definition.evidenceBytes, redactor)
    const cleanup: {name: string; action: () => Promise<void>}[] = []
    const collectors: {name: string; action: (signal: AbortSignal) => Promise<void>}[] = []
    const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
    await mkdir(workspace, {recursive: true}); await mkdir(profile, {recursive: true})
    await evidence.json('scenario', {id: definition.id, version: definition.version, description: definition.description,
      boundary: definition.boundary, modelMode: definition.modelMode, timeoutMs, assessmentTimeoutMs, evidenceBytes: definition.evidenceBytes})
    await log('running')
    try {
      controller.signal.throwIfAborted()
      await definition.run({directory, workspace, profile, ...(manifest.desktop ? {desktop: manifest.desktop} : {}),
        ...(manifest.executionProfile ? {executionProfile: manifest.executionProfile} : {}), signal: controller.signal, deadline, input: manifest.input, evidence, log: diagnostics.log,
        collect: (name, action) => collectors.push({name, action}), defer: (name, action) => cleanup.push({name, action})})
    } catch (error) { await log('exercise', error) }
    clearTimeout(timer)
    await log('collecting')
    const finalSignal = AbortSignal.timeout(30000)
    for (const collector of collectors) {
      try { finalSignal.throwIfAborted(); await collector.action(finalSignal) }
      catch (error) { await log('collect:' + collector.name, error); await evidence.gap(collector.name + ': ' + redactor.error(error)) }
    }
    await log('cleanup')
    for (const owner of cleanup.reverse()) {
      try { await owner.action() }
      catch (error) { await log('cleanup:' + owner.name, error) }
    }
    await evidence.json('trial-errors', errors)
    logging = false
    if (!await diagnostics.close()) await evidence.gap('Worker diagnostic output was incomplete')
    await collectLogs(evidence, join(directory, 'logs/worker.jsonl'), 'logs/worker.jsonl', diagnostics.log.statistics.submitted > 0)
    await evidence.seal()
    await log('grading')
    const assessment = await assess(directory, graders, manifest.source.hash, AbortSignal.timeout(assessmentTimeoutMs), redactor)
    report = {id: manifest.id, variant: manifest.variant,
      status: controller.signal.aborted ? 'interrupted' : errors.length ? 'error' : assessment.status,
      elapsedMs: Date.now() - Date.parse(manifest.started), assessment, errors}
  }
} catch (error) {
  await log('worker', error)
  report = {id: manifest.id, variant: manifest.variant, status: controller.signal.aborted ? 'interrupted' : 'error',
    elapsedMs: Date.now() - Date.parse(manifest.started), errors}
} finally { clearTimeout(timer); await diagnostics.close() }
await log('finalized')
await writeJson(join(directory, 'report.json'), report)
process.exit(0)
