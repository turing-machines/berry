import {modelDefaults} from '../../composition/model-defaults.ts'
import {writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {buildComposition} from '../../native/build.ts'
import type {Execution} from '../../clients/shared/api.ts'
import {cases, routines, sources, type Verdict} from '../fixtures/arbiter-readings.ts'
import {isObject} from '../../utils/object.ts'

const model = modelDefaults.generation.request
const root = resolve(import.meta.dirname, '../..')
type Texts = Readonly<{task: string; report: string; requirement: string; check: string; evidence: string}>
type Run = Readonly<{id: string; decisions: string; verdict: string}>
type Plan = Readonly<{cases: readonly string[]; runs: readonly Run[]}>

const texts = (value: unknown): value is Texts => isObject(value) && ['task', 'report', 'requirement', 'check', 'evidence'].every(key => typeof value[key] === 'string')

export default scenario({
  id: 'arbiter-readings', version: '1', boundary: 'api', modelMode: 'live',
  description: 'The repair gate of the workspace-verify package (list_decisions, then arbitrate_reading) judges recorded observer findings; code compares each verdict with the one the trial\'s verifier result supports.',
  timeoutMs: 1_800_000, assessmentTimeoutMs: 60_000, evidenceBytes: 67_108_864,
  async run(context) {
    // The trial runs isolated from the file system and the texts come from untracked
    // results, so they arrive as input: {texts: {<case id>: {task, report, requirement, check, evidence}}}.
    const {texts: given} = context.input
    if (!isObject(given)) throw new Error('Input requires texts (case id to task, report, requirement, check and evidence)')
    for (const item of cases) if (!texts(given[item.id])) throw new Error('Input texts lack case ' + item.id)
    const runs: Run[] = []
    context.collect('plan', async () => {
      await context.evidence.json('plan', {cases: cases.map(item => item.id), runs} satisfies Plan)
    })
    const assembly = join(context.directory, 'arbiter-readings.yaml')
    await writeFile(assembly, stringify({models: {preference: [model]}, entry: null, permissions: [model],
      limits: {calls: 8, steps: 16, concurrency: 3, timeout: 300000}, capabilities: [], packages: {"berry/openrouter": {version: "2"}}}))
    const driver = await MachineDriver.open(context, assembly)
    const bundle = buildComposition(sources(root), routines.decisions, [routines.arbiter])
    await context.evidence.save('subject.bundle', bundle, 'application/json')
    const prepared = await driver.api.prepare(await driver.api.admit(bundle, context.signal), [model], context.signal)
    const queue = [...cases]
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const {task, report, requirement, check, evidence} = given[next.id] as Texts
        const name = next.id.replaceAll('/', '-')
        const listed = await driver.wait(await driver.invoke(prepared.root, routines.decisions, {task, report}, name + '-decisions'))
        await context.evidence.json('runs/' + next.id + '/decisions', listed)
        const decisions = listed.outcome?.status === 'completed' && isObject(listed.outcome.content) ? listed.outcome.content['decisions'] ?? [] : []
        const judged = await driver.wait(await driver.invoke(prepared.root, routines.arbiter, {task, requirement, check, evidence, decisions}, name + '-verdict'))
        await context.evidence.json('runs/' + next.id + '/verdict', judged)
        runs.push({id: next.id, decisions: 'runs/' + next.id + '/decisions', verdict: 'runs/' + next.id + '/verdict'})
      }
    }
    await Promise.all(Array.from({length: 3}, worker))
  },
  graders: [trajectory, {id: 'verdict-agreement', version: '1', required: true, async assess(evidence) {
    const plan = await evidence.json<Plan>('plan')
    let agree = 0, completed = 0
    const lines: string[] = []
    for (const run of plan.runs) {
      const item = cases.find(item => item.id === run.id)
      if (!item) throw new Error('Run names an unknown case: ' + run.id)
      const listed = await evidence.json<Execution>(run.decisions)
      const judged = await evidence.json<Execution>(run.verdict)
      const found = listed.outcome?.status === 'completed' && isObject(listed.outcome.content) && Array.isArray(listed.outcome.content['decisions']) ? listed.outcome.content['decisions'].length : 'none'
      if (judged.outcome?.status !== 'completed' || !isObject(judged.outcome.content)) { lines.push(`${run.id}: no verdict (${judged.outcome?.status ?? 'unfinished'})`); continue }
      completed++
      const verdict = judged.outcome.content['verdict'] as Verdict, basis = String(judged.outcome.content['basis'])
      if (verdict === item.expected) agree++
      lines.push(`${run.id}: ${verdict} (${basis}; ${found} decisions)${verdict === item.expected ? '' : ` — expected ${item.expected}`}`)
    }
    const observed = plan.runs.length === plan.cases.length && plan.runs.length > 0
    return {status: observed ? 'pass' : 'fail', evidence: ['plan', 'subject.bundle', ...plan.runs.flatMap(run => [run.decisions, run.verdict])],
      metrics: {cases: plan.cases.length, completed, agree},
      explanation: `Model ${model}. ${agree}/${completed} verdicts agree with the expected ones. ${lines.join('. ')}. `
        + 'A pass means every case reached a terminal outcome; the expected verdicts follow the trials\' verifier results and are one reading of them.'}
  }}],
})
