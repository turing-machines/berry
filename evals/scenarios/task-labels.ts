import {modelDefaults} from '../../composition/model-defaults.ts'
import {writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {buildComposition} from '../../native/build.ts'
import type {Execution} from '../../clients/shared/api.ts'
import {classifiers, labelNames, sources, tasks, type LabelName} from '../fixtures/task-labels.ts'
import {isObject} from '../../utils/object.ts'

const classifier = modelDefaults.classification
const root = resolve(import.meta.dirname, '../..')
type Run = Readonly<{task: string; label: LabelName; execution: string; evidence: string}>
type Plan = Readonly<{tasks: readonly string[]; runs: readonly Run[]}>

export default scenario({
  id: 'task-labels', version: '1', boundary: 'api', modelMode: 'live',
  description: 'The three task classifications of the workspace-verify package label Terminal-Bench 2.1 task texts; code compares each label with a hand label written before the run.',
  timeoutMs: 1_800_000, assessmentTimeoutMs: 60_000, evidenceBytes: 67_108_864,
  async run(context) {
    // The trial runs isolated from the file system, and the benchmark dataset stays
    // untracked, so the task texts arrive as input: {texts: {<task id>: <instruction.md>}}.
    const {texts, limit = tasks.length} = context.input
    if (!isObject(texts) || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > tasks.length) {
      throw new Error(`Input requires texts (task id to instruction text) and accepts limit (1 to ${tasks.length})`)
    }
    const selected = tasks.slice(0, limit), runs: Run[] = []
    for (const item of selected) if (typeof texts[item.id] !== 'string') throw new Error('Input texts lack task ' + item.id)
    context.collect('plan', async () => {
      await context.evidence.json('plan', {tasks: selected.map(item => item.id), runs} satisfies Plan)
    })
    const assembly = join(context.directory, 'task-labels.yaml')
    await writeFile(assembly, stringify({models: {preference: [classifier]}, entry: null, permissions: [classifier],
      limits: {calls: 8, steps: 16, concurrency: 3, timeout: 120000}, capabilities: [], packages: {"berry/openrouter": {version: "2"}}}))
    const driver = await MachineDriver.open(context, assembly)
    const names = labelNames.map(label => classifiers[label])
    const bundle = buildComposition(sources(root), names[0]!, names.slice(1))
    await context.evidence.save('subject.bundle', bundle, 'application/json')
    const prepared = await driver.api.prepare(await driver.api.admit(bundle, context.signal), [classifier], context.signal)
    const queue = selected.flatMap(item => labelNames.map(label => ({item, label})))
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const {item, label} = next, name = `${item.id}/${label}`
        const execution = await driver.invoke(prepared.root, classifiers[label], {task: texts[item.id] as string}, name.replace('/', '-'))
        const view = await driver.wait(execution)
        await context.evidence.json('runs/' + name, view)
        runs.push({task: item.id, label, execution, evidence: 'runs/' + name})
      }
    }
    await Promise.all(Array.from({length: 3}, worker))
  },
  graders: [trajectory, {id: 'label-agreement', version: '1', required: true, async assess(evidence) {
    const plan = await evidence.json<Plan>('plan')
    const metrics: Record<string, number> = {tasks: plan.tasks.length, planned: plan.tasks.length * labelNames.length, observed: plan.runs.length}
    const lines: string[] = [], disagreements: string[] = []
    for (const label of labelNames) {
      let agree = 0, total = 0, completed = 0
      for (const run of plan.runs.filter(run => run.label === label)) {
        const item = tasks.find(item => item.id === run.task)
        if (!item) throw new Error('Run names an unknown task: ' + run.task)
        const view = await evidence.json<Execution>(run.evidence)
        total++
        if (view.outcome?.status !== 'completed') continue
        completed++
        const expected = item.labels[label]
        if (view.outcome.content === expected) agree++
        else disagreements.push(`${run.task} ${label}: ${String(view.outcome.content)} (hand label ${expected})`)
      }
      Object.assign(metrics, {[`${label}.agree`]: agree, [`${label}.completed`]: completed, [`${label}.total`]: total})
      lines.push(`${label}: ${agree}/${completed} agree with the hand label`)
    }
    const observed = plan.runs.length === plan.tasks.length * labelNames.length && plan.runs.length > 0
    return {status: observed ? 'pass' : 'fail', evidence: ['plan', 'subject.bundle', ...plan.runs.map(run => run.evidence)], metrics,
      explanation: `Classification ${classifier}. ${lines.join('. ')}. Disagreements: ${disagreements.length ? disagreements.join('; ') : 'none'}. `
        + 'A pass means every planned classification reached a terminal outcome; agreement is with one reader\'s labels, which are not ground truth.'}
  }}],
})
