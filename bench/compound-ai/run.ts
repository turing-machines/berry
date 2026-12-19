import {createHash} from 'node:crypto'
import {appendFileSync, readFileSync} from 'node:fs'
import {mkdir, open} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {each} from '../../adapters/distribution/concurrency.ts'
import {Redactor, writeJson} from '../../evals/evidence.ts'
import {openModelAllowance} from '../../evals/trial-model-usage.ts'
import type {CredentialSource} from '../../host/credential-access.ts'
import {LocalModels, runtimeModelDestinations} from '../../host/local-models.ts'
import {OperatorCredentials} from '../../host/operator-credentials.ts'
import {RuntimeHost} from '../../host/runtime-host.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {guardWorkload, workloadWorkers} from '../../scripts/workload.ts'
import {errorText} from '../../utils/error.ts'
import {Logger} from '../../utils/log.ts'
import {atLeastUSD} from '../../utils/money.ts'
import manifest from './agent/berry.json' with {type: 'json'}

export type StudyDefinition = Readonly<{
  id: 'cascade' | 'filter'
  title: string
  arms: readonly string[]
}>

export const studies: readonly StudyDefinition[] = Object.freeze([
  Object.freeze({
    id: 'cascade',
    title: 'Calibrated Multi-Hop Research Cascade (System 1 while/break + speculative verification + System 2 frontier escalation)',
    arms: Object.freeze(['fast-fixed', 'fast-self-stop', 'fast-jev-stop', 'cascade', 'frontier-self-stop']),
  }),
  Object.freeze({
    id: 'filter',
    title: 'Top-K RAG Semantic Document Filter + Calibrated Cascade vs Isolated Negative Control',
    arms: Object.freeze(['filter-all', 'filter-batch', 'filter-each', 'filter-cascade', 'frontier-all']),
  }),
])

export type BenchmarkItem = Readonly<{
  dataset: string
  id: string
  task: Readonly<{prompt: string; documents: readonly string[]}>
  gold: readonly string[]
}>

const defaultDataPath = join(import.meta.dirname, 'data/multihop-150.jsonl')

function positiveInt(value: string, name: string): number {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Expected positive integer for --${name}`)
  return n
}

function unitFloat(value: string, name: string): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`Expected number in [0, 1] for --${name}`)
  return n
}

function itemHash(item: BenchmarkItem): string {
  return createHash('sha256').update(JSON.stringify([item.dataset, item.id, item.task.prompt])).digest('hex').slice(0, 16)
}

function rotatedArms(arms: readonly string[], index: number, repeat: number): string[] {
  const shift = (index + repeat) % arms.length
  return [...arms.slice(shift), ...arms.slice(0, shift)]
}

function loadSkippedBlocks(dirs: readonly string[] | undefined): Set<string> {
  const skipped = new Set<string>()
  for (const dir of dirs ?? []) {
    const raw = readFileSync(join(resolve(dir), 'trials.jsonl'), 'utf8')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      const row = JSON.parse(line) as {study: string; hash: string; repeat: number}
      skipped.add(`${row.study}\0${row.hash}\0${row.repeat}`)
    }
  }
  return skipped
}

function loadItems(dataPath: string, datasets: readonly string[], limit: number): BenchmarkItem[] {
  const allowed = new Set(datasets)
  const counts = new Map<string, number>()
  const out: BenchmarkItem[] = []
  const raw = readFileSync(resolve(dataPath), 'utf8')
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const item = JSON.parse(line) as BenchmarkItem
    if (!allowed.has(item.dataset)) continue
    const seen = counts.get(item.dataset) ?? 0
    if (seen >= limit) continue
    counts.set(item.dataset, seen + 1)
    out.push(item)
  }
  return out
}

async function main() {
  const {values} = parseArgs({
    options: {
      help: {type: 'boolean'},
      list: {type: 'boolean'},
      data: {type: 'string', default: defaultDataPath},
      out: {type: 'string'},
      studies: {type: 'string', default: 'cascade'},
      arms: {type: 'string'},
      datasets: {type: 'string', default: '2wikimultihopqa,hotpotqa,musique'},
      limit: {type: 'string'},
      repeats: {type: 'string', default: '1'},
      workers: {type: 'string'},
      'budget-usd': {type: 'string', default: '2.00'},
      'stop-tau': {type: 'string', default: '0.50'},
      tau: {type: 'string', default: '0.70'},
      'max-steps': {type: 'string', default: '10'},
      'fast-max-steps': {type: 'string', default: '5'},
      'skip-run': {type: 'string', multiple: true},
      'fast-effort': {type: 'string'},
      'frontier-effort': {type: 'string'},
    },
  })

  if (values.list) {
    console.log(JSON.stringify(studies, null, 2))
    return
  }
  if (values.help || !values.out) {
    console.log([
      'Usage: node --env-file=.env bench/compound-ai/run.ts --out DIR [options]',
      '  --data PATH            JSONL dataset path (default: bench/compound-ai/data/multihop-150.jsonl)',
      '  --out DIR              Fresh output directory for trials.jsonl, runtime.sqlite, receipts.json',
      '  --studies ID,ID        Studies to run: cascade, filter (default: cascade)',
      '  --arms A1,A2           Optional subset of arm names to run within selected studies',
      '  --datasets D1,D2       Datasets to include (default: 2wikimultihopqa,hotpotqa,musique)',
      '  --limit N              Max items per dataset (default: all)',
      '  --repeats N            Paired blocks per item (default: 1)',
      '  --workers N            Parallel item workers (bounded by workloadWorkers())',
      '  --budget-usd USD       Hard OpenRouter Jev allowance cap in USD (default: 2.00)',
      '  --stop-tau P           Jev noul stopping threshold for while/break (default: 0.50)',
      '  --tau P                Jev noul escalation threshold for cascade (default: 0.70)',
      '  --max-steps N          Max retrieval steps per item (default: 10)',
      '  --fast-effort LEVEL    Optional override for fast slot effort (default from berry.json)',
      '  --frontier-effort LVL  Optional override for frontier slot effort (default from berry.json)',
      '  --skip-run DIR         Skip blocks already present in DIR/trials.jsonl (repeatable)',
    ].join('\n'))
    if (!values.help) process.exitCode = 1
    return
  }

  const budget = values['budget-usd']
  if (!budget || atLeastUSD('0', budget)) throw new Error('Specify a positive --budget-usd')
  const repeats = positiveInt(values.repeats, 'repeats')
  const limit = values.limit ? positiveInt(values.limit, 'limit') : Number.MAX_SAFE_INTEGER
  const maxSteps = positiveInt(values['max-steps'], 'max-steps')
  const fastMaxSteps = positiveInt(values['fast-max-steps'], 'fast-max-steps')
  const stopThreshold = unitFloat(values['stop-tau'], 'stop-tau')
  const escalationThreshold = unitFloat(values.tau, 'tau')
  const datasetList = [...new Set(values.datasets.split(',').map(s => s.trim()).filter(Boolean))]
  const armFilter = values.arms ? new Set(values.arms.split(',').map(s => s.trim()).filter(Boolean)) : null
  const selectedStudies = [...new Set(values.studies.split(',').map(s => s.trim()).filter(Boolean))].map(id => {
    const found = studies.find(s => s.id === id)
    if (!found) throw new Error(`Unknown study: ${id}`)
    if (!armFilter) return found
    const filtered = found.arms.filter(a => armFilter.has(a))
    if (!filtered.length) throw new Error(`No arms matching --arms in study ${id}`)
    return Object.freeze({...found, arms: Object.freeze(filtered)})
  })

  await guardWorkload()
  const maxWorkers = workloadWorkers()
  const workers = values.workers ? Math.min(maxWorkers, positiveInt(values.workers, 'workers')) : Math.min(maxWorkers, 3)

  const items = loadItems(values.data, datasetList, limit)
  if (!items.length) throw new Error('No matching benchmark items found')
  const skipped = loadSkippedBlocks(values['skip-run'])

  type Block = Readonly<{study: StudyDefinition; item: BenchmarkItem; hash: string; repeat: number; index: number}>
  const blocks: Block[] = []
  let index = 0
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const study of selectedStudies) {
      for (const item of items) {
        const hash = itemHash(item)
        if (skipped.has(`${study.id}\0${hash}\0${repeat}`)) continue
        blocks.push({study, item, hash, repeat, index: index++})
      }
    }
  }
  if (!blocks.length) throw new Error('All blocks were skipped')

  const directory = resolve(values.out)
  await mkdir(dirname(directory), {recursive: true})
  await mkdir(directory, {mode: 0o700})

  const stop = new AbortController()
  const {signal} = stop
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => stop.abort(new Error(sig)))

  const openRouterKey = process.env.OPENROUTER_API_KEY
  const vault = new OperatorCredentials()
  const vaultSource = await vault.open(signal, runtimeModelDestinations)
  const credentialSource: CredentialSource = {
    ...vaultSource,
    ...(openRouterKey ? {OPENROUTER_API_KEY: openRouterKey} : {}),
  }
  if (!credentialSource.OPENAI_API_KEY) throw new Error('OpenAI connection not found in Berry operator vault')
  if (!credentialSource.OPENROUTER_API_KEY) throw new Error('Missing OPENROUTER_API_KEY in .env or Berry operator vault')

  const redactor = new Redactor(openRouterKey ? [openRouterKey] : [])
  await using diagnostics = await open(join(directory, 'diagnostics.jsonl'), 'wx', 0o600)
  const log = new Logger({
    level: 'warn',
    timestamp: () => new Date().toISOString(),
    monotonic: () => performance.now(),
    sink: {write: record => appendFileSync(diagnostics.fd, JSON.stringify(record) + '\n')},
  })

  await using cleanup = new AsyncDisposableStack()
  const allowance = await openModelAllowance(directory, budget, signal, close => cleanup.defer(close), log)
  cleanup.defer(async () => {
    await allowance.close()
    const usage = await allowance.observe()
    await writeJson(join(directory, 'usage.json'), usage)
    await writeJson(join(directory, 'receipts.json'), await allowance.receipts())
    console.log('OpenRouter Jev usage:', JSON.stringify(usage))
  })

  let refusal: Error | undefined
  const allowedOpenRouterModels = new Set(
    Object.values(manifest.models)
      .filter(pin => pin.provider === 'openrouter')
      .map(pin => pin.model),
  )

  const models = new LocalModels(undefined, log, join(directory, 'custody'), credentialSource, {
    funding(row) {
      if (typeof row.id !== 'string' || !allowedOpenRouterModels.has(row.id)) {
        throw new Error(`Unexpected OpenRouter model dispatch: ${String(row.id)}`)
      }
      const fund = allowance.funding(row)
      return async (ctx, max) => {
        if (refusal) return null
        const reservation = await fund(ctx, max)
        if (!reservation) refusal = new Error('OpenRouter model allowance refused')
        return reservation
      }
    },
  })
  cleanup.defer(() => models.close())

  const host = await RuntimeHost.open({
    id: 'compound-ai',
    models,
    log,
    stateDir: directory,
    database: join(directory, 'runtime.sqlite'),
    sessions: workers,
  }, signal)
  cleanup.defer(() => host.close())

  const {sha256} = await host.store.put(join(import.meta.dirname, 'agent'), signal)
  const slotOverrides: Record<string, {config: Record<string, Value>}> = {}
  if (values['fast-effort']) slotOverrides.fast = {config: {effort: values['fast-effort']}}
  if (values['frontier-effort']) slotOverrides.frontier = {config: {effort: values['frontier-effort']}}

  await writeJson(join(directory, 'config.json'), {
    createdAt: new Date().toISOString(),
    sha256,
    data: resolve(values.data),
    datasets: datasetList,
    studies: selectedStudies,
    pins: manifest.models,
    slotOverrides,
    workers,
    budget,
    repeats,
    limit: values.limit ? limit : null,
    maxSteps,
    fastMaxSteps,
    stopThreshold,
    escalationThreshold,
    totalBlocks: blocks.length,
  })

  await using evidence = await open(join(directory, 'trials.jsonl'), 'wx', 0o600)
  const client = host.connect('operator', Number.MAX_SAFE_INTEGER)
  cleanup.defer(() => client.dispose())

  async function executeArm(input: Value) {
    const start = performance.now()
    const trialSignal = AbortSignal.any([signal, AbortSignal.timeout(300_000)])
    let session: string | null = null
    let status = 'failed'
    let value: Value = null
    try {
      const run = await host.startPackageSession(
        {kind: 'digest', sha256},
        input,
        {
          signal: trialSignal,
          persist: true,
          ...(Object.keys(slotOverrides).length ? {models: slotOverrides} : {}),
        },
      )
      session = run.sessionId
      const outcome = await run.wait()
      status = outcome.status
      value = outcome.value
    } catch (error) {
      if (session) await client.stopSession(session).catch(() => {})
      value = redactor.text(errorText(error)).slice(0, 1000)
    }
    return {session, status, value, ms: Math.round(performance.now() - start)}
  }

  let completed = 0
  const startedAt = performance.now()
  console.log(`Starting Compound AI benchmark: ${blocks.length} blocks, studies=${selectedStudies.map(s => s.id).join(',')}, datasets=${datasetList.join(',')}, workers=${workers}, tau=${escalationThreshold}, stopTau=${stopThreshold}`)

  await each(blocks, workers, signal, async block => {
    const {study, item, hash, repeat, index: blockIndex} = block
    const arms = rotatedArms(study.arms, blockIndex, repeat)
    const results = []
    for (const arm of arms) {
      if (refusal || signal.aborted) break
      const input: Value = {
        study: study.id,
        arm,
        task: {prompt: item.task.prompt, documents: [...item.task.documents]},
        limit: maxSteps,
        fastMaxSteps,
        stopThreshold,
        escalationThreshold,
      }
      const trial = await executeArm(input)
      results.push({arm, ...trial})
      if (trial.status !== 'completed') {
        console.warn(`[WARN] ${study.id} ${item.dataset}/${item.id} arm=${arm} status=${trial.status} value=${String(trial.value).slice(0, 180)}`)
        if ((await allowance.observe()).usage.unpriced) {
          refusal ??= new Error('Unpriced OpenRouter provider failure')
        }
      }
    }
    const row = {
      study: study.id,
      dataset: item.dataset,
      id: item.id,
      hash,
      repeat,
      armOrder: arms,
      results,
    }
    appendFileSync(evidence.fd, JSON.stringify(row) + '\n')
    if (refusal) throw refusal
    completed++
    if (completed % 5 === 0 || completed === blocks.length) {
      const elapsedSec = ((performance.now() - startedAt) / 1000).toFixed(1)
      const openRouterUsd = (await allowance.observe()).usage.usd
      console.log(`[PROGRESS] ${completed}/${blocks.length} blocks (${elapsedSec}s) | OpenRouter Jev billed=$${openRouterUsd}`)
    }
  })

  console.log(`Finished ${completed} blocks in ${((performance.now() - startedAt) / 1000).toFixed(1)}s. Output: ${directory}`)
}

if (import.meta.main) await main()
