import {modelDefaults} from '../../composition/model-defaults.ts'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {OpenRouterComponent} from '../../components/openrouter/component.ts'
import {describeModels} from '../../composition/models.ts'
import {buildComposition} from '../../native/build.ts'
import {tokenUsage} from '../../machine/models/usage.ts'
import {addUSD, modelCost} from '../../machine/models/cost.ts'
import {isObject} from '../../utils/object.ts'
import type {Execution} from '../../clients/shared/api.ts'
import {arms, cases, mark, sources, type Arm} from '../fixtures/prompt-or-chain.ts'

const classifier = modelDefaults.classification
type Run = Readonly<{arm: Arm; case: string; repeat: number; execution: string; status: string; elapsedMs: number; evidence: string}>
type Plan = Readonly<{generation: string; model: string; repeats: number; cases: readonly string[]; runs: readonly Run[]}>

// Exact two-sided sign test over discordant pairs; 1 when there are none.
function signTest(first: number, second: number): number {
  const n = first + second, k = Math.min(first, second)
  let term = 0.5 ** n, tail = 0
  for (let i = 0; i <= k; i++) { tail += term; term = term * (n - i) / (i + 1) }
  return Math.min(1, 2 * tail)
}

export default scenario({
  id: 'prompt-or-chain', version: '1', boundary: 'api', modelMode: 'live',
  description: 'One generation routine, a chain of generation positions and the same chain with classification at its decisions answer identical support tickets from identical instructions; code grades each result against rule-derived truth.',
  timeoutMs: 10_800_000, assessmentTimeoutMs: 120_000, evidenceBytes: 268_435_456,
  async run(context) {
    const {generation = modelDefaults.generation.request, repeats = 1, limit = cases.length} = context.input
    if (typeof generation !== 'string' || typeof repeats !== 'number' || !Number.isSafeInteger(repeats) || repeats < 1 || repeats > 5
      || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > cases.length) {
      throw new Error(`Input accepts generation (a request generation connection), repeats (1 to 5) and limit (1 to ${cases.length} cases)`)
    }
    const descriptor = describeModels([new OpenRouterComponent()], [generation]).models[0]!
    if (descriptor.operation !== 'generation' || descriptor.interaction !== 'request') throw new Error('generation must name a request generation connection')
    const selected = cases.slice(0, limit), runs: Run[] = []
    context.collect('plan', async () => {
      await context.evidence.json('plan', {generation, model: descriptor.id, repeats, cases: selected.map(item => item.id), runs} satisfies Plan)
    })
    // The machine receives only the two connections under comparison.
    const assembly = join(context.directory, 'prompt-or-chain.yaml')
    await writeFile(assembly, stringify({models: {preference: [generation, classifier]}, entry: null, permissions: [generation, classifier],
      limits: {calls: 32, steps: 96, concurrency: 2, timeout: 600000}, capabilities: [], packages: {"berry/openrouter": {version: "2"}}}))
    const driver = await MachineDriver.open(context, assembly)
    const bundle = buildComposition(sources(descriptor.interaction), arms[0].entry, arms.slice(1).map(arm => arm.entry))
    await context.evidence.save('subject.bundle', bundle, 'application/json')
    const prepared = await driver.api.prepare(await driver.api.admit(bundle, context.signal), [generation, classifier], context.signal)
    // Each repetition visits every case in every arm; the arm order rotates so
    // no arm always runs first against the provider.
    const queue = Array.from({length: repeats}, (_, repeat) => selected.flatMap((item, index) =>
      arms.map((_, offset) => ({item, arm: arms[(index + repeat + offset) % arms.length]!, repeat})))).flat()
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const {item, arm, repeat} = next, name = `${arm.id}/${item.id}-${repeat}`, started = Date.now()
        const execution = await driver.invoke(prepared.root, arm.entry, {ticket: item.ticket}, name.replace('/', '-'))
        const view = await driver.wait(execution)
        await context.evidence.json('runs/' + name, view)
        runs.push({arm: arm.id, case: item.id, repeat, execution, status: view.outcome!.status, elapsedMs: Date.now() - started, evidence: 'runs/' + name})
      }
    }
    await Promise.all(Array.from({length: 4}, worker))
  },
  graders: [trajectory, {id: 'paired-comparison', version: '1', required: true, async assess(evidence) {
    const plan = await evidence.json<Plan>('plan')
    const expected = plan.cases.length * plan.repeats * arms.length
    const metrics: Record<string, number> = {cases: plan.cases.length, repeats: plan.repeats, planned: expected, observed: plan.runs.length}
    // Cost uses the machine's own catalog estimate over reported usage, at the
    // catalog prices of the grading source; it is not a provider invoice.
    const descriptors = new Map(describeModels([new OpenRouterComponent()], [plan.generation, classifier]).models.map(model => [model.connection, model]))
    const correct = new Map<string, boolean>(), totals = Object.fromEntries(arms.map(arm => [arm.id, {runs: 0, completed: 0, correct: 0, queue: 0, decision: 0, reply: 0,
      calls: 0, input: 0, output: 0, unreported: 0, usd: '0', unpriced: 0, elapsed: [] as number[], revised: 0}]))
    for (const run of plan.runs) {
      const item = cases.find(item => item.id === run.case)
      if (!item) throw new Error('Run names an unknown case: ' + run.case)
      const view = await evidence.json<Execution>(run.evidence), total = totals[run.arm]!
      const result = view.outcome?.status === 'completed' ? view.outcome.content : null, marks = mark(item, result)
      total.runs++; total.elapsed.push(run.elapsedMs)
      if (result !== null) total.completed++
      if (marks.queue) total.queue++
      if (marks.decision) total.decision++
      if (marks.reply) total.reply++
      if (marks.correct) total.correct++
      if (isObject(result) && result.verdict === 'revise') total.revised++
      correct.set(`${run.arm}/${run.case}/${run.repeat}`, marks.correct)
      for (const call of view.calls) {
        if (call.target?.kind !== 'tool' || !['generate', 'classify'].includes(call.target.definition.name)) continue
        total.calls++
        const content = call.outcome?.status === 'completed' ? call.outcome.content : null
        const reported = isObject(content) ? content.usage : undefined
        const usage = tokenUsage(reported), descriptor = descriptors.get(call.target.id)
        if (usage?.input_tokens == null || usage.output_tokens == null) total.unreported++
        else { total.input += usage.input_tokens; total.output += usage.output_tokens }
        const cost = descriptor ? modelCost(descriptor, reported) : {usd: null}
        if (cost.usd === null) total.unpriced++
        else total.usd = addUSD(total.usd, cost.usd)
      }
    }
    const lines: string[] = []
    for (const arm of arms) {
      const total = totals[arm.id]!, sorted = total.elapsed.sort((a, b) => a - b), usd = Number(total.usd)
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0, mean = sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : 0
      Object.assign(metrics, {[`${arm.id}.runs`]: total.runs, [`${arm.id}.completed`]: total.completed, [`${arm.id}.correct`]: total.correct,
        [`${arm.id}.queueCorrect`]: total.queue, [`${arm.id}.decisionCorrect`]: total.decision, [`${arm.id}.replyCorrect`]: total.reply,
        [`${arm.id}.revised`]: total.revised, [`${arm.id}.modelCalls`]: total.calls, [`${arm.id}.inputTokens`]: total.input, [`${arm.id}.outputTokens`]: total.output,
        [`${arm.id}.callsWithoutUsage`]: total.unreported, [`${arm.id}.estimatedUSD`]: usd, [`${arm.id}.estimatedUSDPerRun`]: total.runs ? usd / total.runs : 0,
        [`${arm.id}.unpricedCalls`]: total.unpriced, [`${arm.id}.medianElapsedMs`]: median, [`${arm.id}.meanElapsedMs`]: Math.round(mean)})
      lines.push(`${arm.id}: ${total.correct}/${total.runs} correct, ${total.calls} model calls, median ${(median / 1000).toFixed(1)} s per run, `
        + `estimated USD ${total.usd}${total.unpriced ? ` (${total.unpriced} calls unpriced)` : ''}`)
    }
    const pairs = [['prompt', 'chain'], ['prompt', 'chain_jev'], ['chain', 'chain_jev']] as const, summaries: string[] = []
    for (const [first, second] of pairs) {
      let onlyFirst = 0, onlySecond = 0
      for (const id of plan.cases) for (let repeat = 0; repeat < plan.repeats; repeat++) {
        const a = correct.get(`${first}/${id}/${repeat}`), b = correct.get(`${second}/${id}/${repeat}`)
        if (a === undefined || b === undefined) continue
        if (a && !b) onlyFirst++
        if (b && !a) onlySecond++
      }
      const p = signTest(onlyFirst, onlySecond)
      Object.assign(metrics, {[`${first}_vs_${second}.only_${first}`]: onlyFirst, [`${first}_vs_${second}.only_${second}`]: onlySecond, [`${first}_vs_${second}.signTestP`]: p})
      summaries.push(`${first} against ${second}: ${onlyFirst} runs only ${first} solved, ${onlySecond} only ${second} solved, sign test p=${p.toFixed(3)}`)
    }
    const observed = plan.runs.length === expected && arms.every(arm => totals[arm.id]!.completed > 0)
    return {status: observed ? 'pass' : 'fail', evidence: ['plan', 'subject.bundle', ...plan.runs.map(run => run.evidence)], metrics,
      explanation: `Generation ${plan.generation} (${plan.model}), classification ${classifier}. ${lines.join('. ')}. ${summaries.join('. ')}. `
        + 'A pass means every planned run reached a terminal outcome and every arm completed at least once; it does not name a winner. '
        + 'Elapsed time is wall time from invocation to the terminal outcome with four runs in flight. Cost is the catalog estimate over reported usage, not an invoice. '
        + 'The comparison covers this one support-ticket task and these connections, not chains or prompts in general.'}
  }}],
})
