import {mkdir, readFile, appendFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {readPackageCase, repositoryScenario} from './suite.ts'
import {credentials, Evidence, EvidenceReader, Redactor, writeJson} from './evidence.ts'
import {Steps, readSteps} from './steps.ts'
import {caseBundle, caseRoutine} from './reviewer.ts'
import {openSubject} from './package-subject.ts'
import {isObject} from '../utils/object.ts'
import {evaluateCase} from './assessment.ts'
import {collectionTimeoutMs, defaultAssessmentMs, isPackageCase, trialLifetime} from './scenario.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import type {Outcome} from '../runtime/control/outcome.ts'
import type {CredentialAccess} from '../host/credential-access.ts'
import type {TrialActivity, WorkerReport} from './trial.ts'
import type {TrialContext} from './scenario.ts'
import {Diagnostics, collectLogs} from './diagnostics.ts'
import {logError} from '../utils/log.ts'
import {borrowCredential} from './worker-credential.ts'
import {retryMessage} from '../adapters/content/session-result.ts'
import {openModelAllowance} from './trial-model-usage.ts'

const directory = process.argv[2]!
const preparing = performance.now()
const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
const sourceDirectory = resolve(directory, manifest.source.directory)
const redactor = new Redactor(credentials(process.env))
// Only public operation metadata goes over the existing supervisor channel.
// Display updates never forward prompt, provider or tool payloads.
const publish = (activity: TrialActivity, label: string) => {
  if (process.connected) process.send?.({activity, label: redactor.text(label).slice(0, 1024)}, () => {})
}
const observe = manifest.observe ? publish : undefined
const runtimeActivity = new Map([
  ['session.opened', 'Session opened'], ['generation.dispatch', 'Model request started'],
  ['generation.completed', 'Model request completed'], ['generation.refused', 'Model request refused'],
  ['generation.unresolved', 'Model request unconfirmed'],
])
const diagnostics = new Diagnostics(join(directory, 'logs/worker.jsonl'), manifest.logLevel ?? 'debug', 'evaluation', observe && (record => {
  const {name, attributes} = record
  const event = runtimeActivity.get(name)
  if (event) observe('runtime', [event, attributes.statusCode, attributes.reason].filter(value => value !== undefined).join(' '))
}))
let logging = true
const errors: {phase: string; message: string}[] = []
const log = async (phase: string, error?: unknown) => {
  if (logging) diagnostics.log.scope('evaluation').emit(error === undefined ? 'info' : 'error', 'evaluation.phase',
    {phase: phase.split(':')[0], ...(error === undefined ? {} : logError(error))})
  if (error === undefined) publish('phase', phase)
  const record = {at: new Date().toISOString(), phase, ...(error === undefined ? {} : {message: redactor.error(error)})}
  if (error !== undefined) errors.push({phase, message: record.message!})
  await appendFile(join(directory, 'lifecycle.jsonl'), JSON.stringify(record) + '\n', {mode: 0o600})
}
const controller = new AbortController()
const abort = () => controller.abort(new Error('Evaluation interrupted'))
process.on('message', message => {if (message && typeof message === 'object' && 'type' in message && message.type === 'cancel') abort()})
process.once('SIGTERM', abort); process.once('SIGINT', abort)
// Windows observers have no Linux PID namespace. Loss of the exact fork parent
// must still close their process pipes so each Windows Job Object loses its
// lifetime owner. Retain incomplete files; do not invent a finalized report.
process.once('disconnect', () => process.exit(125))
let report: WorkerReport, timer: ReturnType<typeof setTimeout> | undefined
let userLatency: WorkerReport['userLatency']
const begin = (timeoutMs: number, assessmentTimeoutMs: number) => {
  // A recorded UTC start is chronology, not a duration. Imports and evidence
  // preparation cannot consume the subject's allowance before it can execute.
  diagnostics.log.scope('evaluation').emit('info', 'evaluation.prepared', {durationMs: performance.now() - preparing, outcome: 'completed'})
  process.send?.({timeoutMs, assessmentTimeoutMs})
  timer = setTimeout(() => controller.abort(new DOMException('Trial deadline exceeded', 'TimeoutError')), timeoutMs)
  return Date.now() + timeoutMs
}
try {
  await using resources = new AsyncDisposableStack()
  const allowance = manifest.fundingDirectory && await openModelAllowance(resolve(directory, manifest.fundingDirectory),
    undefined, controller.signal, close => resources.defer(close), diagnostics.log)
  // The supervisor admits this one module from the sealed snapshot before forking.
  const definition = manifest.subject ? await readPackageCase(sourceDirectory, manifest.scenario)
    : await repositoryScenario(sourceDirectory, manifest.scenario, path => path === manifest.scenario)
  const timeoutMs = Math.min(manifest.timeoutMs, definition.timeoutMs)
  const assessmentTimeoutMs = definition.assessmentTimeoutMs ?? defaultAssessmentMs
  const grants: Record<string, CredentialAccess> = Object.fromEntries(Object.entries(manifest.credentials ?? {}).map(([name, selection]) =>
    [name, borrowCredential(name, selection as Pick<CredentialAccess, 'revision' | 'destination'>, redactor)]))
  const direct = manifest.executionProfile?.direct
  const lifetime = trialLifetime(timeoutMs, assessmentTimeoutMs)
  const request = {id: manifest.id, deadline: Date.parse(manifest.started) + lifetime}
  const bundle = manifest.subject && await caseBundle(sourceDirectory, controller.signal)
  const parameters = 'parameters' in definition ? definition.parameters ?? null : null
  const assessmentOptions = {...(bundle && {case: {bundle, parameters, input: manifest.input}}), allowance, request, redactor, source: {...process.env, ...grants}, direct, planned: manifest.reviewers}
  if (manifest.reassess) {
    begin(Math.min(timeoutMs, assessmentTimeoutMs), assessmentTimeoutMs)
    const assessment = await evaluateCase(manifest.reassess, definition.graders, manifest.gradingRevision, controller.signal, assessmentOptions)
    report = {id: manifest.id, variant: manifest.variant, status: assessment.status, assessment, errors}
  } else {
    const evidence = new Evidence(join(directory, 'evidence'), definition.evidenceBytes, redactor)
    const cleanup: {name: string; action: () => Promise<void>}[] = []
    const collectors: {name: string; action: (signal: AbortSignal) => Promise<void>}[] = []
    const workspace = join(directory, 'workspace'), profile = join(directory, 'profile')
    await mkdir(workspace, {recursive: true}); await mkdir(profile, {recursive: true})
    await evidence.json('scenario', {id: definition.id, version: definition.version, description: definition.description,
      boundary: definition.boundary, modelMode: definition.modelMode, timeoutMs, assessmentTimeoutMs, evidenceBytes: definition.evidenceBytes})
    await log('running')
    let started: number | undefined
    const program = isPackageCase(definition)
      ? await caseRoutine(bundle, definition.run, workspace, 'scenario', controller.signal, direct, manifest.reviewers?.['scenario/' + definition.id]) : undefined
    if (program && JSON.stringify(program.plan) !== JSON.stringify(manifest.reviewers?.['scenario/' + definition.id]))
      throw new Error('Scenario routine or model selection differs from the evaluation plan.')
    let subjectOperation: Awaited<ReturnType<typeof openSubject>> | undefined
    const resources: BindingDefinition[] = [
      {id: 'evaluation.subject', body: null, executor: {async execute(call) {
        if (!subjectOperation) throw new Error('The subject placement is closed')
        return {status: 'completed', value: await subjectOperation(call.input, call.id)}
      }}},
      {id: 'evaluation.record', body: null, executor: {async execute(call) {
        const input = call.input
        if (!isObject(input) || typeof input.name !== 'string' || input.value === undefined) throw new Error('Expected an evidence name and value')
        await evidence.json(input.name, input.value)
        return {status: 'completed', value: null}
      }}},
    ]
    const exercise: BindingDefinition = {...(program && {imports: Object.fromEntries(program.composition.entries)}), id: 'scenario/' + definition.id, body: {revision: manifest.gradingRevision, scenario: definition.id},
      executor: {async execute(call) {
        const deadline = begin(timeoutMs, assessmentTimeoutMs)
        started = performance.now()
        const active = AbortSignal.any([controller.signal, call.signal])
        active.throwIfAborted()
        const context: TrialContext = {directory, workspace, profile, steps: new Steps(evidence, undefined, undefined, active, observe),
          ...(observe && {observe(event) {
            if (event.type === 'retry') observe('runtime', retryMessage(event.value))
            else observe('agent', event.value)
          }}),
          ...(manifest.executionProfile ? {executionProfile: manifest.executionProfile} : {}), signal: active, deadline, input: call.input as TrialContext['input'], evidence, log: diagnostics.log,
          collect: (name, action) => collectors.push({name, action}), defer: (name, action) => cleanup.push({name, action})}
        try {
          if (isPackageCase(definition)) {
            subjectOperation = await openSubject(context, manifest.id, sourceDirectory, manifest.subject, {bundle, definition}, grants, allowance)
            try {
              return await (await call.call(definition.run, {input: call.input, parameters})).wait()
            } finally {subjectOperation = undefined}
          } else await definition.run(context)
          return {status: 'completed', value: null}
        } catch (error) {return {status: 'failed', value: redactor.error(error)}}
      }}}
    const collect = async (outcome: Outcome) => {
      if (outcome.status !== 'completed') await log('exercise', new Error(typeof outcome.value === 'string' ? outcome.value : JSON.stringify(outcome)))
      clearTimeout(timer)
      diagnostics.log.scope('evaluation').emit(errors.length || controller.signal.aborted ? 'warn' : 'info', 'evaluation.exercise',
        {...(started !== undefined && {durationMs: performance.now() - started}), outcome: controller.signal.aborted
          ? controller.signal.reason?.name === 'TimeoutError' ? 'deadline' : 'cancelled' : errors.length ? 'failed' : 'completed'})
      await log('collecting')
      const finalSignal = AbortSignal.timeout(collectionTimeoutMs)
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
      const recorded = await readSteps(await EvidenceReader.open(evidence.directory))
      userLatency = recorded.map(({name, record, status, durationMs}) => ({name, record, status, durationMs}))
      await log('grading')
    }
    const assessment = await evaluateCase(directory, definition.graders, manifest.gradingRevision, AbortSignal.timeout(lifetime), {
      ...assessmentOptions, exercise: {...(program && {program, resources}), binding: exercise, input: manifest.input, assessmentTimeoutMs, collect},
    })
    report = {id: manifest.id, variant: manifest.variant,
      status: controller.signal.aborted ? 'interrupted' : errors.length ? 'error' : assessment.status,
      assessment, errors}
  }
} catch (error) {
  await log('worker', error)
  report = {id: manifest.id, variant: manifest.variant, status: controller.signal.aborted ? 'interrupted' : 'error',
    errors}
} finally { clearTimeout(timer); await diagnostics.close() }
if (report.status === 'interrupted' && !errors.length) await log('interrupted', controller.signal.reason)
await log('finalized')
await writeJson(join(directory, 'report.json'), {...report, ...(userLatency && {userLatency}),
  ...(controller.signal.reason?.name === 'TimeoutError' && {timedOut: true})})
process.exit(0)
