import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {readCompiledSource} from '../../native/compile.ts'
import type {Json} from '../../machine/memory/value.ts'

const cases = [
  {request: 'ReAct', expected: 'patterns.react'},
  {request: 'Separate high-level planning from actions and revise the plan after observing each executed step.', expected: 'patterns.plan_and_act'},
  {request: 'Plan predictable tool calls up front using variables for future results, execute that blueprint, then synthesize an answer.', expected: 'patterns.rewoo'},
  {request: 'Create a dependency graph of tool calls and execute dependency-ready operations in parallel.', expected: 'patterns.llm_compiler'},
  {request: 'Use the same model to critique and revise the current draft repeatedly within this task.', expected: 'patterns.self_refine'},
  {request: 'After a failed trial, record a lesson from its actual feedback and use that memory on the next attempt.', expected: 'patterns.reflexion'},
  {request: 'Generate independent solutions and choose the most common normalized final answer.', expected: 'patterns.self_consistency'},
  {request: 'Generate several candidates, have a verifier score each one, and select the highest scoring eligible candidate.', expected: 'patterns.best_of_n'},
  {request: 'Turn a draft into verification questions, answer each without seeing the draft answer, then reconcile the checks.', expected: 'patterns.chain_of_verification'},
  {request: 'RLM: keep long input in an external environment, inspect it programmatically and recursively delegate subproblems.', expected: 'patterns.recursive_language_models'},
  {request: 'Compare ReAct and ReWOO and show how to combine planning with verification.', expected: 'patterns.composition_patterns'},
  {request: 'Show the catalog of composition design patterns.', expected: 'patterns.composition_patterns'},
]

type Observation = Readonly<{request: string; expected: string; execution: string;
  status: string; selected: string | null; exact: boolean}>

export default scenario({
  id: 'composition-patterns', version: '1', boundary: 'api', modelMode: 'live',
  description: 'Select shipped design-pattern guides with Jev and verify exact ordinary load results on an isolated machine.',
  timeoutMs: 600000, evidenceBytes: 67_108_864,
  async run(context) {
    const observations: Observation[] = []
    context.collect('selections', async () => { await context.evidence.json('selections', {cases, observations}) })
    const driver = await MachineDriver.open(context, 'evals/fixtures/patterns.yaml')
    for (const [index, item] of cases.entries()) {
      const execution = await driver.start(item.request, 'pattern-' + index)
      const view = await driver.wait(execution)
      await context.evidence.json('cases/' + index, {request: item.request, expected: item.expected, view})
      let selected: string | null = null, exact = false
      if (view.outcome?.status === 'completed') {
        const receipt = view.outcome.content as {address: string; value: Json; retain: boolean}
        const source = readCompiledSource(receipt.value)
        selected = source.source.definition.name
        exact = receipt.retain === true && !('model' in source.source) && !('code' in source.source)
          && isDeepStrictEqual(receipt.value, await driver.api.value(receipt.address, context.signal))
      }
      observations.push({...item, execution, selected, exact, status: view.outcome?.status ?? view.status})
    }
  },
  graders: [trajectory, {id: 'guide-selection', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: typeof cases; observations: Observation[]}>('selections')
    const matched = result.observations.filter(item => item.status === 'completed' && item.exact && item.selected === item.expected).length
    return {status: result.observations.length === result.cases.length && matched === result.cases.length ? 'pass' : 'fail',
      explanation: 'Each original design request must select the expected guide and return its exact retained content. This grades selector quality, not generated agent quality.',
      evidence: ['selections'], metrics: {expected: result.cases.length, observed: result.observations.length, matched}}
  }}],
})
