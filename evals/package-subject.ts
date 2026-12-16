import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {nativeOperations} from '../runtime/native-operations.ts'
import {fileRead} from '../adapters/files/read.ts'
import {archiveBindings} from '../adapters/archive/bindings.ts'
import {pdfBindings} from '../adapters/pdf/bindings.ts'
import {localWorkspace, workspaceTools} from '../host/workspace-tools.ts'
import {readRuntimeConfig} from '../runtime/config.ts'
import {serperDestination, serperSearch} from './fixtures/serper.ts'
import {webSearch} from '../adapters/web/reads.ts'
import {webTransfers} from '../adapters/web/transfers.ts'
import {LocalModels} from '../host/local-models.ts'
import {isReference} from '../runtime/memory/reference.ts'
import {Request} from '../runtime/history/request.ts'
import type {Outcome} from '../runtime/control/outcome.ts'
import {historyValueFields} from '../runtime/control/history-entry.ts'
import {HistorySnapshot} from '../runtime/control/history-snapshot.ts'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {CredentialAccess} from '../host/credential-access.ts'
import {modelAdapters} from '../host/models.ts'
import {PackageStore} from '../host/package-store.ts'
import {RuntimeHost} from '../host/runtime-host.ts'
import type {Value} from '../runtime/memory/value.ts'
import {isObject} from '../utils/object.ts'
import type {ModelAllowance} from './model-allowance.ts'
import {evaluationProgram, type CasePackage} from './reviewer.ts'
import type {EvaluationModel, PackageCase, TrialContext} from './scenario.ts'

type Fixtures = {bundle: CasePackage; definition: PackageCase}
export type TrialSubject = Readonly<{entry: string; root: string; models: readonly string[]}>

export const subjectFile = 'subject.tgz'

export function subjectModels(direct?: EvaluationModel) {
  return direct ? [{...direct, id: direct.provider + '/' + direct.model, kind: 'generation' as const}] : []
}

export async function openSubject(
  context: TrialContext,
  requestId: string,
  source: string,
  subject: TrialSubject,
  fixtures: Fixtures,
  credentials: Readonly<Record<string, CredentialAccess>> = {},
  allowance?: ModelAllowance,
) {
  const {signal, profile, evidence, log} = context
  const archiveBytes = await readFile(join(source, subjectFile), {signal})
  const store = new PackageStore(join(profile, 'packages'), undefined, log)
  const blobDir = join(source, 'blobs')
  for (const name of (await readdir(blobDir).catch(() => [])).sort()) {
    if (name.endsWith('.tgz')) await store.put(await readFile(join(blobDir, name), {signal}), signal)
  }
  const stored = await store.put(archiveBytes, signal)
  if (stored.sha256 !== subject.root) throw new Error('Evaluation subject differs from the selected package')

  const policy = context.executionProfile
  if (policy?.direct) {
    const adapter = modelAdapters[policy.direct.provider]
    if (adapter && !credentials[adapter.key] && !process.env[adapter.key]) {
      throw new Error(`Missing model credential ${adapter.key}`)
    }
  }

  const openedPackage = await store.open({kind: 'digest', sha256: stored.sha256}, signal)
  const binding = openedPackage.manifest.name
  if (!binding || openedPackage.manifest.main !== subject.entry) throw new Error('Evaluation subject entry differs from the selected package')
  const workspace = await localWorkspace(profile)
  const bindings = new Map([fileRead, ...workspaceTools(workspace, log), ...archiveBindings(), ...pdfBindings()]
    .map(([, binding]) => [binding.id, binding] as const))
  const privateBindings: BindingDefinition[] = []
  let generation: BindingDefinition | undefined
  if (fixtures.definition.fixtures?.length) {
    const fixtureInput: BindingDefinition = {id: 'evaluation.fixture_input', body: null,
      executor: {execute: async () => ({status: 'completed', value: fixtures.definition.input ?? null})}}
    const fixtureWorkspace = await localWorkspace(join(profile, 'fixtures'))
    const imports: Record<string, string> = {fixture_input: fixtureInput.id}
    for (const operation of nativeOperations.values()) imports[operation.id] = operation.id
    for (const [, binding] of workspaceTools(fixtureWorkspace, log)) {
      const scoped = {...binding, id: 'case/fixture/' + binding.id}
      imports[binding.id.replaceAll('.', '_')] = scoped.id
      privateBindings.push(scoped)
    }
    imports.files_read = fileRead[1].id
    privateBindings.push(fixtureInput)
    const targets = new Map<string, string>()
    for (const {requirement, routine} of fixtures.definition.fixtures) {
      if (!isObject(requirement) || Object.keys(requirement).length !== 1 || typeof requirement.kind !== 'string')
        throw new Error('A fixture requires one operation kind')
      const target = fixtures.bundle.manifest.entries?.[routine]
      if (!target) throw new Error('Unknown fixture entry: ' + routine)
      if (targets.has(requirement.kind)) throw new Error('Duplicate fixture for ' + requirement.kind)
      targets.set(requirement.kind, target)
    }
    const {composition} = await evaluationProgram(fixtures.bundle, targets, 'case/fixture', imports, profile, signal, policy?.direct)
    privateBindings.push(...composition.bindings)
    for (const [kind, entry] of composition.entries) {
      const root = composition.bindings.find(binding => binding.id === entry)!
      const binding = {...root, id: kind}
      if (kind === 'generation') generation = binding
      else bindings.set(kind, binding)
    }
  }
  const serper = credentials.SERPER_API_KEY
  if (serper) {
    if (bindings.has('web.search')) throw new Error('Search has both a fixture and a live provider')
    bindings.set('web.search', webSearch('web.search', 'Search for public sources through Serper.', async (query, limit, active) =>
      serperSearch(await serper.read(serperDestination, active), query, limit, active))[1])
  }
  if (policy?.direct && !bindings.has('web.download')) {
    for (const [, binding] of webTransfers()) if (binding.id === 'web.download') bindings.set(binding.id, binding)
  }
  const open = async () => {
    const models = policy?.direct && new LocalModels(policy.direct, log, profile, credentials,
      allowance && {funding: row => allowance.funding(row)})
    const host = await RuntimeHost.open({id: requestId, stateDir: profile, database: join(profile, 'runtime.sqlite'),
      sessions: 4, bindings: [...bindings.values()], ...(models && {models}), privateBindings, ...(generation && {generation}),
      ...(policy?.callsPerInput !== undefined && {configuration: {modules: [], trust: new Map(), runtime: readRuntimeConfig({callsPerInput: policy.callsPerInput})}}), ...(log && {log})}, signal)
    try {
      if (!host.registry.resolve(binding)) await host.deploy(binding, stored.sha256, signal)
      const client = host.connect(requestId, context.deadline)
      return {client, binding, async close() {client.dispose(); await host.close()}}
    } catch (error) {await host.close(); throw error}
  }
  let opened = await open()
  context.defer('subject', () => opened.close())
  await evidence.json('subject', {...subject, digest: stored.sha256})

  let session: string | undefined
  context.collect('subject history', async collecting => {
    if (!session) throw new Error('The scenario did not start the selected agent')
    const history = opened.client.history
    const snapshot = await HistorySnapshot.open(history, {sessionId: session}, collecting)
    const values = new Set<string>()
    let index = 0
    for await (const page of snapshot) {
      for (const entry of page.entries) {
        for (const value of [...historyValueFields.map(field => entry[field]), (entry.outcome as Outcome | undefined)?.value]) {
          if (!isReference(value) || values.has(value.$ref)) continue
          await evidence.json('values/' + value.$ref.slice(7), await history.readValue({sessionId: session, position: entry.position, ref: value.$ref}, collecting))
          values.add(value.$ref)
        }
      }
      await evidence.json('history/' + ++index, page)
    }
  })
  let after: string | undefined
  const events = async (id: string) => (await opened.client.streamSessionEvents(id, {after}, signal))[Symbol.asyncIterator]()
  let stream: Awaited<ReturnType<typeof events>> | undefined
  context.defer('subject stream', async () => {await stream?.return?.(undefined)})

  return async (request: Value, callId: string): Promise<Value> => {
    if (!isObject(request)) throw new Error('Expected a subject operation')
    const execute = async () => {
      const {operation, value, until} = request
      if (until !== undefined && until !== 'output' && until !== 'text' && until !== 'outcome') throw new Error('Unknown subject observation')
      if (operation === 'read' && until === undefined) throw new Error('A read requires an observation')
      if (operation === 'start') {
        if (session) throw new Error('This trial already admitted its subject')
        const admission = await opened.client.startSession({binding: opened.binding, input: value ?? null, persist: true, deadline: context.deadline, requestId}, signal)
        session = admission.sessionId
      } else {
        if (!session) throw new Error('Start the subject before using its session')
        switch (operation) {
          case 'send':
            if (value === undefined) throw new Error('Input requires a value')
            await opened.client.writeSessionInput(session, {requestId: Request.keyForCall(callId), value}, signal)
            break
          case 'end': await opened.client.closeSessionInput(session); break
          case 'restart':
            await stream?.return?.(undefined)
            stream = undefined
            await opened.close()
            opened = await open()
            break
          case 'status': return (await opened.client.readSession(session, signal)).status
          case 'read': break
          default: throw new Error('Unknown subject operation')
        }
      }
      if (until === undefined) return null
      stream ??= await events(session)
      for (;;) {
        const next = await stream.next()
        if (next.done) throw new Error('Subject stream ended before the requested observation')
        const event = next.value
        if (event.type === 'output') after = event.position
        if (event.type === 'retry') context.observe?.(event)
        if (event.type === 'output' && isObject(event.value) && typeof event.value.progress === 'string')
          context.observe?.({type: 'progress', value: event.value.progress})
        if (event.type === 'outcome' || event.type === 'output' && (until === 'output' || until === 'text' && typeof event.value === 'string'))
          return {type: event.type, value: event.value} as Value
      }
    }
    return typeof request.step === 'string' ? context.steps.run(request.step, execute) : execute()
  }
}
