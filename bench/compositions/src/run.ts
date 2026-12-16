import {randomUUID} from 'node:crypto'
import {mkdir, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {openModelAllowance} from '../../../evals/trial-model-usage.ts'
import {localCommands} from '../../../adapters/computer/command.ts'
import {openrouter} from '../../../adapters/models/openrouter/provider.ts'
import {Workspace} from '../../../adapters/workspace/workspace.ts'
import {LocalModels} from '../../../host/local-models.ts'
import {modelCatalog} from '../../../host/model-catalog.ts'
import {RuntimeHost} from '../../../host/runtime-host.ts'
import {workspaceTools} from '../../../host/workspace-tools.ts'
import {Logger} from '../../../utils/log.ts'
import {isObject} from '../../../utils/object.ts'
import {benchmarkCases, materializeCase, type BenchmarkCase, type CaseKind, type Track} from './fixtures.ts'
import {gradeCase} from './grade.ts'
import {computeCostUsd, formatMarkdownReport, modelRates, type Arm, type TrialRecord} from './metrics.ts'

export const defaultModel = 'deepseek/deepseek-v4.1-flash'

type RunConfig = Readonly<{
  model: string
  cases: readonly BenchmarkCase[]
  arms: readonly Arm[]
  repetitions: number
  concurrency: number
  timeoutMs: number
  budgetUSD?: string
  outputDir: string
  listOnly: boolean
}>

function agentDirectory(root: string, kind: CaseKind, arm: Arm): string {
  if (kind === 'analysis' && arm === 'composition') return join(root, 'bench/compositions/agents/analysis-map-reduce')
  return join(root, `bench/compositions/agents/${kind}-${arm}`)
}

function entryName(kind: CaseKind): string {
  return kind === 'audit' ? 'audit' : 'solve'
}

function parseArgs(argv: readonly string[]): RunConfig {
  const map = new Map<string, string>()
  let listOnly = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--list') {listOnly = true; continue}
    if (arg === '--help' || arg === '-h') {
      console.log([
        'Usage: node --env-file-if-exists=.env bench/compositions/src/run.ts [options]',
        '  --model <id>            OpenRouter model ID (default: deepseek/deepseek-v4.1-flash)',
        '  --cases <id,id,...>     Comma-separated case IDs',
        '  --track <audit|code|scientific|control|repository>',
        '  --arms <baseline,composition>',
        '  --repetitions <k>       Runs per case per arm (default: 3)',
        '  --concurrency <n>       Parallel trials (default: 2)',
        '  --timeout-ms <ms>       Per-trial timeout in ms (default: 180000)',
        '  --budget-usd <USD>      Equal provider funding allowance for each trial',
        '  --output <dir>          Output directory (default: bench/compositions/results/<stamp>)',
        '  --list                  Print available cases and exit',
      ].join('\n'))
      process.exit(0)
    }
    if (arg.startsWith('--') && i + 1 < argv.length) map.set(arg, argv[++i]!)
    else throw new Error('Unexpected argument: ' + arg)
  }

  let selected = [...benchmarkCases]
  const track = map.get('--track') as Track | undefined
  if (track) {
    if (!['audit', 'code', 'scientific', 'control', 'repository'].includes(track)) throw new Error('Invalid --track: ' + track)
    selected = selected.filter(c => c.track === track)
  }
  const caseList = map.get('--cases')
  if (caseList) {
    const wanted = new Set(caseList.split(',').map(s => s.trim()).filter(Boolean))
    selected = selected.filter(c => wanted.has(c.id))
    for (const id of wanted) if (!selected.some(c => c.id === id)) throw new Error('Unknown case ID: ' + id)
  }
  const arms = (map.get('--arms') ?? 'baseline,composition').split(',').map(s => s.trim()).filter(Boolean) as Arm[]
  if (!arms.length || arms.some(a => a !== 'baseline' && a !== 'composition')) throw new Error('Invalid --arms')
  const repetitions = Number(map.get('--repetitions') ?? '3')
  const concurrency = Number(map.get('--concurrency') ?? '2')
  const timeoutMs = Number(map.get('--timeout-ms') ?? '180000')
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error('Invalid --repetitions')
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('Invalid --concurrency')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 5000) throw new Error('Invalid --timeout-ms')
  const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')
  const outputDir = resolve(map.get('--output') ?? join('bench/compositions/results', stamp))
  const budgetUSD = map.get('--budget-usd')
  return {model: map.get('--model') ?? defaultModel, cases: selected, arms, repetitions, concurrency, timeoutMs, outputDir, listOnly,
    ...(budgetUSD !== undefined && {budgetUSD})}
}

async function runTrial(
  agentDirs: ReadonlyMap<string, string>,
  item: BenchmarkCase,
  arm: Arm,
  repetition: number,
  model: string,
  timeoutMs: number,
  trialDir: string,
  signal: AbortSignal,
  budgetUSD?: string,
): Promise<TrialRecord> {
  const workspaceDir = join(trialDir, 'workspace')
  const logsDir = join(trialDir, 'logs')
  await mkdir(workspaceDir, {recursive: true})
  await mkdir(logsDir, {recursive: true})
  await materializeCase(item, workspaceDir)

  const workspace = new Workspace(workspaceDir)
  const storePath = join(logsDir, 'runtime.sqlite')
  const custody = join(logsDir, 'custody')
  await mkdir(custody, {recursive: true})
  const started = Date.now()
  const log = new Logger({level: 'warn', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(), sink: {write() {}}})

  const pkgDir = agentDirs.get(`${item.kind}-${arm}`)!
  const entry = entryName(item.kind)
  const trialSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const commands = item.kind === 'code' ? localCommands(workspace, join(logsDir, 'processes'), log) : undefined
  await using funding = new AsyncDisposableStack()
  const allowance = budgetUSD === undefined ? undefined
    : await openModelAllowance(logsDir, budgetUSD, trialSignal, close => funding.defer(close), log)
  if (allowance) funding.defer(async () => {
    await allowance.close()
    await writeFile(join(logsDir, 'model-usage.json'), JSON.stringify(await allowance.observe()) + '\n')
  })

  const host = await RuntimeHost.open({
    id: `${item.id}-${arm}-r${repetition}`,
    stateDir: logsDir,
    database: storePath,
    sessions: 1,
    models: new LocalModels({provider: 'openrouter', model}, log, custody, process.env,
      allowance && {funding: row => allowance.funding(row)}),
    bindings: [
      ...(commands ? commands.facilities.map(([, def]) => def) : []),
      ...workspaceTools(workspace, log).map(([, def]) => def),
    ],
    log,
  }, trialSignal)

  let sessionId = ''
  let status = 'failed'
  let output: unknown = null
  let errorText: string | undefined
  const calls = 1
  const measuredRequests = 0, inputTokens = 0, cachedTokens = 0, outputTokens = 0, peakContextTokens = 0

  try {
    const input = item.truth.kind === 'analysis'
      ? {prompt: item.prompt, outputFormat: 'Return a JSON object with one property named "rows". Its value is an array of data rows. '
          + 'Each row is an array of strings. The columns, in order, are ' + item.truth.columns.join(', ') + '. '
          + 'Include data rows only. Omit the column header and Markdown fences.'}
      : item.truth.kind === 'audit'
      ? {prompt: item.prompt, queries: item.truth.queries}
      : item.truth.kind === 'nolima'
        ? {prompt: item.prompt, questions: item.truth.questions}
        : {prompt: item.prompt}
    const run = await host.startPackageSession({kind: 'dir', path: pkgDir}, input, {
      entry,
      persist: true,
      requestId: randomUUID(),
      signal: trialSignal,
    })
    sessionId = run.sessionId
    const outcome = await run.wait()
    status = outcome.status
    output = outcome.value
    if (status !== 'completed') errorText = JSON.stringify(output ?? status)
  } catch (error) {
    errorText = error instanceof Error ? error.message : String(error)
  } finally {
    await host.close().catch(() => {})
    await workspace.close().catch(() => {})
  }

  const grade = await gradeCase(workspaceDir, item, output)
  const rates = modelRates(model)
  const costUsd = computeCostUsd({inputTokens, cachedTokens, outputTokens}, rates)
  const meta = isObject(output) && isObject(output._meta) ? output._meta : undefined
  const verificationCaught = Number(meta?.verificationCaught ?? meta?.reviewCaughtIssues ?? 0) || 0

  const record: TrialRecord = {
    caseId: item.id,
    track: item.track,
    arm,
    repetition,
    model,
    sessionId,
    status,
    elapsedMs: Date.now() - started,
    calls,
    usage: {requests: measuredRequests, inputTokens, cachedTokens, outputTokens, peakContextTokens, costUsd},
    verificationCaught,
    grade,
    ...(errorText !== undefined && {error: errorText}),
  }

  await writeFile(join(trialDir, 'summary.json'), JSON.stringify(record, null, 2) + '\n')
  await writeFile(join(trialDir, 'output.json'), JSON.stringify(output, null, 2) + '\n')
  await rm(workspaceDir, {recursive: true, force: true}).catch(() => {})
  return record
}

async function main() {
  const config = parseArgs(process.argv.slice(2))
  if (config.listOnly) {
    for (const c of config.cases) {
      console.log(`${c.id.padEnd(22)} ${c.track.padEnd(9)} ${c.kind.padEnd(6)} ~${String(c.estimatedTokens).padStart(6)} tok  ${c.description}`)
    }
    return
  }

  const selected = modelCatalog('openrouter', openrouter, config.model).candidates
    .find(item => item.kind === 'generation' && item.model === config.model)
  if (!selected) throw new Error(`Model "${config.model}" is not in OpenRouter generation catalog`)
  if (!process.env.OPENROUTER_API_KEY) throw new Error('Set OPENROUTER_API_KEY (or pass --env-file-if-exists=.env)')

  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const stop = new AbortController()
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => stop.abort(new Error(sig)))

  await mkdir(config.outputDir, {recursive: true})
  const agentDirs = new Map<string, string>()
  const needed = new Set(config.cases.flatMap(c => config.arms.map(arm => `${c.kind}:${arm}`)))
  for (const pair of needed) {
    const [kind, arm] = pair.split(':') as [CaseKind, Arm]
    agentDirs.set(`${kind}-${arm}`, agentDirectory(root, kind, arm))
  }

  const jobs: {item: BenchmarkCase; arm: Arm; repetition: number}[] = []
  for (let rep = 1; rep <= config.repetitions; rep++) {
    for (const item of config.cases) {
      // Alternate which treatment starts first in successive paired repetitions.
      for (const arm of rep % 2 ? config.arms : [...config.arms].reverse()) jobs.push({item, arm, repetition: rep})
    }
  }

  console.error(`Running ${jobs.length} trials (${config.cases.length} cases × ${config.arms.length} arms × ${config.repetitions} reps) on ${config.model}`)
  const results: TrialRecord[] = []
  let cursor = 0
  const workers = Array.from({length: Math.min(config.concurrency, jobs.length)}, async () => {
    while (cursor < jobs.length && !stop.signal.aborted) {
      const job = jobs[cursor++]!
      const dir = join(config.outputDir, `${job.item.id}__${job.arm}__r${job.repetition}`)
      const rec = await runTrial(agentDirs, job.item, job.arm, job.repetition, config.model, config.timeoutMs, dir, stop.signal, config.budgetUSD)
      results.push(rec)
      const mark = rec.grade.pass ? 'PASS' : 'FAIL'
      console.error(`[${results.length}/${jobs.length}] ${mark} ${rec.caseId} (${rec.arm}#${rec.repetition}) score=${rec.grade.score} peak=${rec.usage.peakContextTokens}tok cost=$${rec.usage.costUsd.toFixed(4)} ${(rec.elapsedMs / 1000).toFixed(1)}s${rec.verificationCaught ? ` caught=${rec.verificationCaught}` : ''}`)
    }
  })
  await Promise.all(workers)

  const report = formatMarkdownReport(config.model, config.repetitions, results)
  await writeFile(join(config.outputDir, 'report.json'), JSON.stringify({model: config.model, repetitions: config.repetitions,
    timeoutMs: config.timeoutMs, budgetUSD: config.budgetUSD, trials: results}, null, 2) + '\n')
  await writeFile(join(config.outputDir, 'report.md'), report)
  console.log('\n' + report)
  console.error('Saved full report & SQLite Histories to ' + config.outputDir)
}

if (import.meta.main) await main()
