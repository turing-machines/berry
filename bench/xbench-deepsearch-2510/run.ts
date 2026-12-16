import {createHash} from 'node:crypto'
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {evaluatePackage} from '../../evals/package.ts'
import {subjectModels} from '../../evals/package-subject.ts'
import {caseBundle, caseRoutine} from '../../evals/reviewer.ts'
import {capturePackageSuite} from '../../evals/suite.ts'
import {guardWorkload} from '../../scripts/workload.ts'

const bench = import.meta.dirname
const agent = resolve(bench, '../../agents/deep-researcher')
// COS, Frontier Agent, DSH and ReAct use this backbone in arXiv:2612.03504, Table 2.
// The COS OpenRouter profile selects this ID. The 1017 release has a separate ID.
const backbone = {provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash'}
// A source read can invoke several runtime routines. Count those separately from the model spending limit.
const callsPerInput = 2048
const timeoutMs = 60 * 60 * 1000
const published = {COS: 78, 'Frontier Agent': 74, 'DeepSeek Harness': 79, ReAct: 72}
const dataset = 'https://github.com/xbench-ai/xbench-evals/blob/17c562192cc7e62215bfb98b65e9f8806fb95504/data/DeepSearch-2510.csv'
const comparison = 'https://arxiv.org/html/2612.03504v1#S4.T2'
const backboneProfile = 'https://github.com/yiranz624/COS/blob/c646da048cc8a9993e156ff9a980f9d1a1c34c44/orchestrations/profiles/deepseek_v41_flash.yaml'

async function questions(selected?: ReadonlySet<string>) {
  const bytes = await readFile(join(bench, 'DeepSearch-2510.csv'))
  if (createHash('sha256').update(bytes).digest('hex') !== 'a9378e56b05ec8f007b8ecc8f6ac74900abafd558267acd5839d0d05fbc6977a')
    throw new Error('Expected the pinned, encrypted DeepSearch-2510 dataset: ' + dataset)
  // This pinned CSV has five unquoted fields per line. Preserve its canary at rest.
  const rows = []
  for (const line of bytes.toString('utf8').trimEnd().split(/\r?\n/).slice(1)) {
    const [id, prompt, reference, , canary] = line.split(',')
    const name = 'q' + id
    if (selected && !selected.has(name)) continue
    const key = Buffer.from(canary!)
    function decode(encoded: string) {
      const value = Buffer.from(encoded, 'base64')
      for (let i = 0; i < value.length; i++) value[i] = value[i]! ^ key[i % key.length]!
      return new TextDecoder('utf-8', {fatal: true}).decode(value)
    }
    rows.push({id: name, parameters: {turns: [{question: decode(prompt!)}], answer: decode(reference!)}})
  }
  if (selected && selected.size !== rows.length) throw new Error('Choose case IDs from q101 through q200.')
  return rows
}

async function stage(directory: string, rows: Awaited<ReturnType<typeof questions>>) {
  await cp(agent, directory, {recursive: true, filter: path => !basename(path).startsWith('.') && basename(path) !== 'node_modules'})
  const evals = join(directory, 'evals')
  await cp(join(bench, 'judge.md'), join(evals, 'judge.md'))
  await cp(join(bench, 'grade.mjs'), join(evals, 'grade.mjs'))
  const manifest = join(evals, 'berry.json')
  const evaluator = JSON.parse(await readFile(manifest, 'utf8'))
  evaluator.entries.grade = 'grade.mjs#grade'
  await writeFile(manifest, JSON.stringify(evaluator))
  // Only the public question crosses the subject port. The reference stays in
  // evaluator parameters, outside both the subject bundle and its fixture input.
  await writeFile(join(evals, 'suite.json'), JSON.stringify({
    description: 'xbench-DeepSearch-2510 with the COS comparison backbone',
    defaults: {run: 'observe', modelMode: 'live', timeoutMs, assessmentTimeoutMs: 120000,
      // Retain source-heavy History and the worker logs together so a delivered answer can be sealed for grading.
      evidenceBytes: 128 * 1024 * 1024, graders: [{id: 'answer', version: '1', required: true, assess: 'grade', reads: ['delivered']}],
      fixtures: ['computer.exec', 'computer.write_stdin'].map(kind => ({requirement: {kind}, routine: 'offline-computer'}))},
    cases: Object.fromEntries(rows.map(({id, parameters}) => [id, {parameters}])),
  }))
}

function checkModels(selections: readonly {provider: string; model: string}[]) {
  if (!selections.length || selections.some(s => s.provider !== backbone.provider || s.model !== backbone.model))
    throw new Error('Benchmark requires the comparison backbone for every model role: ' + JSON.stringify(selections))
}

const {values} = parseArgs({options: {plan: {type: 'boolean'}, cases: {type: 'string'},
  'budget-usd': {type: 'string'}, 'output-dir': {type: 'string'}, help: {type: 'boolean', short: 'h'}}})
if (values.help) {
  console.log('node --env-file-if-exists=.env bench/xbench-deepsearch-2510/run.ts --plan | --budget-usd USD [--cases q101,q102] [--output-dir PATH]')
  process.exit(0)
}
if (!values.plan && !values['budget-usd']) throw new Error('Choose --plan or set the total --budget-usd for the live run.')
if (!values.plan) await guardWorkload()
const cases = values.cases?.split(',')
const selected = cases && new Set(cases)
if (selected && selected.size !== cases!.length) throw new Error('Duplicate xbench case ID.')
const rows = await questions(selected)
const directory = await mkdtemp(join(tmpdir(), 'berry-xbench-'))
const controller = new AbortController()
for (const event of ['SIGINT', 'SIGTERM'] as const) process.once(event, () => controller.abort(new Error(event)))
const {signal} = controller
try {
  await stage(directory, rows)
  const protocol = {dataset, cases: rows.map(row => row.id), backbone, backboneProfile, judge: backbone.model, callsPerInput, timeoutMs,
    search: 'Serper', pageReader: 'Berry web_download', comparison, publishedQuestions: 100,
    publishedAccuracyPercent: published, publishedJudge: 'google/gemini-2.0-flash-001', publishedSearch: 'Serper'}
  if (values.plan) {
    const {declared} = await capturePackageSuite(directory, signal, 'evaluation')
    const evaluator = await caseBundle(directory, signal)
    const definition = declared[0]!
    const judge = await caseRoutine(evaluator, 'grade', directory, 'grade', signal, backbone)
    await caseRoutine(evaluator, definition.run, directory, 'scenario', signal, backbone)
    checkModels(subjectModels(backbone))
    checkModels(judge.selected)
    console.log(JSON.stringify(protocol, null, 2))
  } else {
    const result = await evaluatePackage(directory, signal, {live: async () => backbone, search: 'serper', callsPerInput,
      credentials: async () => ({OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY, SERPER_API_KEY: process.env.SERPER_API_KEY}),
      budget: async () => values['budget-usd']!,
      outputDirectory: resolve(values['output-dir'] ?? join(bench, 'results')),
      progress(event) {
        if (event.type === 'plan') checkModels(event.models)
        if (event.type === 'result') console.error(event.trial.scenario, event.trial.status)
      }})
    const correct = result.counts.pass ?? 0
    const finished = correct + (result.counts.fail ?? 0) === result.requested && result.assessable === result.requested
    const summary = {...protocol, requested: result.requested, attempted: result.attempted, assessable: result.assessable,
      correct, accuracyPercent: finished ? 100 * correct / result.requested : null,
      counts: result.counts, report: result.reportPath}
    await writeFile(join(dirname(result.reportPath), 'xbench.json'), JSON.stringify(summary, null, 2) + '\n')
    console.log(JSON.stringify(summary, null, 2))
    if (summary.accuracyPercent === null) process.exitCode = 1
  }
} finally {
  await rm(directory, {recursive: true, force: true})
}
