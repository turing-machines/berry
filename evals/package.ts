import {mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {dirname, isAbsolute, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {physicalPath} from '../adapters/files/physical-path.ts'
import {evaluationDirectory, manifestFilename} from '../host/package-manifest.ts'
import {PackageStore} from '../host/package-store.ts'
import {runtimeSources} from '../adapters/distribution/sources.ts'
import {operatorDirectory} from '../host/operator-directory.ts'
import {readRuntimeConfig} from '../runtime/config.ts'
import {modelCatalog} from '../host/model-catalog.ts'
import {modelAdapters} from '../host/models.ts'
import {addUSD} from '../utils/money.ts'
import {caseBundle, caseRoutine, ReviewerProviderRequired, type ReviewPlan} from './reviewer.ts'
import {credentials, digest, Redactor, writeJson} from './evidence.ts'
import {subjectModels, subjectFile, type TrialSubject} from './package-subject.ts'
import {experimentPlan, runCases, type CaseResult, type CaseStart} from './cases.ts'
import {summary} from './report.ts'
import {capturePackageSuite} from './suite.ts'
import type {TrialActivity, TrialOptions} from './trial.ts'
import {credentialGrant} from './worker-credential.ts'
import {serperDestination} from './fixtures/serper.ts'
import {openModelAllowance} from './trial-model-usage.ts'
import type {CredentialSource} from '../host/credential-access.ts'
import type {EvaluationModel} from './scenario.ts'
import {modelKinds, type ModelKind} from '../runtime/models/kind.ts'

// The fork supervisor mounts executable inputs separately from the user's checkout
// and profile. npm may hoist dependencies above the package installation.
export async function evaluationWorker() {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const installed = import.meta.url.endsWith('.js')
  const path = join(root, 'evals', installed ? 'worker.js' : 'worker.ts')
  const read = new Set<string>()
  for (const item of [...runtimeSources, 'sdk', 'evals', 'package.json', 'mise.toml']) {
    const file = join(root, item)
    if (await stat(file, {throwIfNoEntry: false})) read.add(file)
  }
  for (let parent = dirname(path);; parent = dirname(parent)) {
    const modules = join(parent, 'node_modules')
    if (await stat(modules, {throwIfNoEntry: false})) {
      read.add(modules)
      read.add(await realpath(modules))
    }
    if (dirname(parent) === parent) break
  }
  let identity: string
  if (installed) identity = digest(await readFile(join(root, 'source.json')))
  else {
    // An agent-only commit can change HEAD with identical harness inputs.
    // Pin the selected trees and their uncommitted changes.
    const git = (...args: string[]) => execFileSync('git', args, {cwd: root, maxBuffer: 64 << 20})
    const paths = [...runtimeSources, 'evals', 'sdk', 'package-lock.json']
    const untracked = git('ls-files', '--others', '--exclude-standard', '-z', '--', ...paths).toString().split('\0').filter(Boolean)
    const changes = await Promise.all(untracked.map(async name => [name, digest(await readFile(join(root, name)))]))
    identity = digest(JSON.stringify([digest(git('ls-tree', '-z', 'HEAD', '--', ...paths)), digest(git('diff', '--binary', '--no-ext-diff', 'HEAD', '--', ...paths)), changes]))
  }
  return {worker: path, read: [...read], identity}
}

// Subject bytes may change between candidates. Only evaluator inputs define the rubric revision.
export function packageGradingRevision(source: Pick<import('./source.ts').Snapshot, 'files'>, harness: string) {
  const suite = Object.entries(source.files).filter(([path]) => path.startsWith(evaluationDirectory + '/')).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return digest(JSON.stringify([suite, harness]))
}

type PlannedModel = EvaluationModel & {kind: ModelKind | 'scenario' | 'evaluator'}
export type EvaluationProgress =
  | {type: 'plan'; subject: string; scenarios: readonly string[]; repetitions: number; models: readonly PlannedModel[]}
  | CaseStart
  | {type: 'activity'; kind: TrialActivity; label: string}
  | {type: 'result'; trial: CaseResult}

export async function evaluatePackage(path: string, signal: AbortSignal, options: Readonly<{
  live: () => Promise<EvaluationModel>
  credentials: () => Promise<CredentialSource>
  budget: () => Promise<string>
  search?: 'serper'
  callsPerInput?: number
  cases?: readonly string[]
  outputDirectory?: string
  repetitions?: number
  progress?: (event: EvaluationProgress) => void
  beforeTrial?: (remaining: number) => Promise<void>
}>) {
  const callAllowance = options.callsPerInput === undefined ? {} : {callsPerInput: readRuntimeConfig({callsPerInput: options.callsPerInput}).callsPerInput}
  const home = physicalPath(options.outputDirectory ?? join(operatorDirectory(), 'evaluations'))
  // Source and suite captures must never acquire evidence from a previous run.
  const within = relative(physicalPath(path), home).split(sep).join('/')
  if (within !== '..' && !within.startsWith('../') && !isAbsolute(within) && !within.startsWith('.'))
    throw new Error('Evaluation output overlaps captured package files. Choose a directory outside the package or --output-dir .artifacts.')
  const {root, declarations, declared} = await capturePackageSuite(path, signal, 'evaluation')
  const selected = options.cases && new Set(options.cases)
  const definitions = selected ? declared.filter(row => selected.has(row.id)) : declared
  if (selected && (!selected.size || selected.size !== options.cases!.length || definitions.length !== selected.size))
    throw new Error('Select distinct case names from evals/suite.json')
  const plan = experimentPlan(definitions.map(row => ({scenario: row.id, ...(row.input && {input: row.input})})), options.repetitions ?? 1)
  const {repetitions} = plan
  await mkdir(home, {recursive: true, mode: 0o700})
  const tmpStoreDir = await mkdtemp(join(home, '.pack-'))
  let closure: Awaited<ReturnType<PackageStore['packClosure']>>
  try {
    closure = await new PackageStore(tmpStoreDir).packClosure(root, signal)
  } finally {
    await rm(tmpStoreDir, {recursive: true, force: true}).catch(() => {})
  }
  const packed = closure.at(-1)!
  const entry = packed.manifest.main
  if (!entry) throw new Error(`Select a callable "main" entrypoint in ${manifestFilename} to evaluate this package.`)
  const subject = {root: packed.sha256, entry}
  const record = await mkdtemp(join(home, 'experiment-')), source = join(record, 'source')
  const reportPath = join(record, 'report.json')
  // Once a record exists, capture failures belong to the experiment's report.
  try {
    const saved = join(source, evaluationDirectory)
    await mkdir(saved, {recursive: true})
    const files: Record<string, string> = {[subjectFile]: digest(packed.bytes)}
    await writeFile(join(source, subjectFile), packed.bytes, {signal})
    if (closure.length > 1) {
      await mkdir(join(source, 'blobs'), {recursive: true})
      for (let i = 0; i < closure.length - 1; i++) {
        const dep = closure[i]!
        const rel = 'blobs/' + dep.sha256.slice('sha256:'.length) + '.tgz'
        await writeFile(join(source, rel), dep.bytes, {signal})
        files[rel] = digest(dep.bytes)
      }
    }
    for (const relPath of declarations.listFiles()) {
      const dest = join(saved, ...relPath.split('/'))
      await mkdir(dirname(dest), {recursive: true})
      const fileBytes = declarations.read(relPath)
      await writeFile(dest, fileBytes, {signal})
      files[evaluationDirectory + '/' + relPath] = digest(fileBytes)
    }
    const snapshot = {directory: source, files, dependencies: {}, hash: digest(JSON.stringify(files))}
    await writeJson(join(record, 'source.json'), {...snapshot, directory: 'source'})
    const harness = await evaluationWorker()
    const evaluator = await caseBundle(source, signal)
    const live = definitions.some(d => d.modelMode === 'live') ? await options.live() : undefined
    const adapter = live && modelAdapters[live.provider]
    let sourceCredentials = live ? await options.credentials() : {}
    const serper = options.search && credentialGrant(serperDestination, 'SERPER_API_KEY', sourceCredentials)
    if (options.search && !serper) throw new Error('Serper search requires a live subject and a SERPER_API_KEY credential.')
    if (live) {
      if (!adapter) throw new Error('Package evaluation requires a direct model provider. Selected ' + live.provider
        + '. Choose --provider and --model from: ' + Object.keys(modelAdapters).join(', '))
      if (!sourceCredentials[adapter.key]) throw new Error('Connect the provider with berry runtime models --provider ' + live.provider + ' before running live trials.')
      modelCatalog(live.provider, adapter, live.model)
    }
    let defaultModel = live
    const models = new Map<string, PlannedModel>()
    function include(kind: PlannedModel['kind'], {provider, model}: EvaluationModel) {
      models.set(JSON.stringify([kind, provider, model]), {kind, provider, model})
    }
    const reviews = {scenario: new Map<string, ReviewPlan>(), grade: new Map<string, ReviewPlan>()}
    async function reviewPlan(role: keyof typeof reviews, entryName: string) {
      const known = reviews[role].get(entryName)
      if (known) return known
      const link = () => caseRoutine(evaluator, entryName, record, role, signal, defaultModel)
      let review: Awaited<ReturnType<typeof link>>
      try {review = await link()} catch (error) {
        if (!(error instanceof ReviewerProviderRequired) || defaultModel) throw error
        defaultModel = await options.live()
        review = await link()
      }
      reviews[role].set(entryName, review.plan)
      for (const candidate of review.selected) include(role === 'grade' ? 'evaluator' : 'scenario', candidate)
      return review.plan
    }
    const trials: {subject: TrialSubject; reviewers: Record<string, ReviewPlan>}[] = []
    for (const definition of definitions) {
      signal.throwIfAborted()
      const selectedModels = subjectModels(definition.modelMode === 'live' ? live : undefined)
      for (const candidate of selectedModels) include(candidate.kind, candidate)
      const reviewers: Record<string, ReviewPlan> = Object.create(null)
      reviewers['scenario/' + definition.id] = await reviewPlan('scenario', definition.run)
      for (const grader of definition.graders) reviewers['grade/' + grader.id] = await reviewPlan('grade', grader.assess)
      trials.push({subject: {...subject, models: selectedModels.map(m => m.id)}, reviewers})
    }
    const roles: readonly PlannedModel['kind'][] = [...modelKinds, 'scenario', 'evaluator']
    const plannedModels = [...models.values()].sort((a, b) => roles.indexOf(a.kind) - roles.indexOf(b.kind))
    options.progress?.({type: 'plan', subject: packed.manifest.name ?? root, scenarios: plan.cases.map(item => item.scenario), repetitions, models: plannedModels})
    const budgetUSD = live || plannedModels.length ? addUSD(await options.budget(), '0') : undefined
    if (budgetUSD === '0') throw new Error('Select a positive total evaluation budget.')
    const fundingDirectory = join(record, 'funding')
    await using funding = new AsyncDisposableStack()
    if (budgetUSD) await mkdir(fundingDirectory)
    const allowance = budgetUSD ? await openModelAllowance(fundingDirectory, budgetUSD, signal, close => funding.defer(close)) : undefined
    if (allowance) funding.defer(() => allowance.close())
    if (!live && plannedModels.length) sourceCredentials = await options.credentials()
    const grants = new Map<string, ReturnType<typeof credentialGrant>>()
    for (const {provider} of [...plannedModels, ...(live ? [live] : [])]) {
      if (!grants.has(provider)) grants.set(provider, credentialGrant('model:' + provider, modelAdapters[provider]!.key, sourceCredentials))
    }
    // The complete private evaluation tree pins shared fixtures and imported
    // graders. Comparing agent revisions requires the same measurement conditions.
    const gradingRevision = packageGradingRevision(snapshot, harness.identity)
    const execution = {...(options.search && {search: options.search}), ...callAllowance}
    const protocol = digest(JSON.stringify({gradingRevision, ...execution,
      budget: budgetUSD, logging: process.env.BERRY_LOG ?? 'debug', node: process.version, platform: process.platform, arch: process.arch}))
    const settings = {repetitions, models: plannedModels, ...execution, ...(budgetUSD && {budgetUSD}), ...(live && {provider: live.provider, model: live.model})}
    const hostSecrets = credentials(process.env)
    const result = await runCases(snapshot, record, plan, {signal, ...options.beforeTrial && {beforeTrial: options.beforeTrial}}, (item, start) => {
      options.progress?.(start)
      const {subject, reviewers} = trials[start.caseIndex]!, scenario = definitions[start.caseIndex]!, subjectLive = scenario.modelMode === 'live'
      const providers = new Set([...Object.values(reviewers).flatMap(review => Object.values(review.models).map(model => model.provider)), ...(subjectLive && live ? [live.provider] : [])])
      const credentials = Object.fromEntries([...providers].flatMap(provider => {
        const grant = grants.get(provider)
        return grant ? [[modelAdapters[provider]!.key, grant]] : []
      }))
      if (subjectLive && serper) credentials.SERPER_API_KEY = serper
      return {scenario, input: item.input, harness, subject, reviewers, credentials, gradingRevision, signal, hostSecrets,
        ...(budgetUSD && {fundingDirectory}),
        ...((budgetUSD || callAllowance.callsPerInput !== undefined) && {executionProfile: {budgetUSD: budgetUSD ?? '0',
          ...callAllowance, ...(subjectLive && live && {direct: live})}}),
        ...(options.progress && {onActivity: (kind, label) => options.progress?.({type: 'activity', kind, label})})} satisfies TrialOptions
    }, async state => writeJson(reportPath, {subject, settings, protocol, ...state,
      ...(allowance && {budgetUsage: (await allowance.observe()).usage})}), trial => options.progress?.({type: 'result', trial}))
    return {reportPath, subject, settings, protocol, ...result, ...(allowance && {budgetUsage: (await allowance.observe()).usage})}
  } catch (error) {
    const diagnostic = new Redactor(credentials(process.env)).error(error)
    const previous = await readFile(reportPath, 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return {...summary(plan, []), trials: []}
    })
    await writeJson(reportPath, {...previous, subject, status: signal.aborted ? 'interrupted' : 'error', error: diagnostic})
    throw new Error(diagnostic + '. Evaluation report at ' + reportPath, {cause: error})
  }
}
