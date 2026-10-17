import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {readCompiledSource} from '../../native/compile.ts'
import type {Json} from '../../machine/memory/value.ts'

type Case = Readonly<{id: string; value: string; expected: string}>
// The shipped UI guide selector (bundles/ui gen_ui) picks the guide a request needs.
const cases: Case[] = [
  {id: 'ready-made-ui', value: 'I need a normal settings form with text fields, a dropdown and a submit button. Use the installed ready-made components.', expected: 'ui.catalogs'},
  {id: 'custom-canvas-ui', value: 'Build a custom interactive canvas drawing surface with freehand strokes and browser pointer events; standard form components cannot express it.', expected: 'ui.html'},
  {id: 'action-state-contract', value: 'Explain how a form action reads and updates the state of its originating instance, handles a stale version and replaces the existing UI revision.', expected: 'ui.actions'},
  {id: 'a2ui-explicit-profile', value: 'Show the supported A2UI message format and installed forms catalog.', expected: 'ui.a2ui'},
  {id: 'application-packaging', value: 'How do I declare a retained application interface in a bundle and keep it available on the same instance after the chat response?', expected: 'ui.packaging'},
]
type Observation = Readonly<{id: string; execution: string; status: string; expected: string; actual: Json}>

export default scenario({
  id: 'ui-guide-choice', version: '1', boundary: 'api', modelMode: 'live',
  description: 'The shipped UI guide selector chooses the guide each contrastive request needs.',
  timeoutMs: 600000, evidenceBytes: 67_108_864,
  async run(context) {
    const observations: Observation[] = []
    context.collect('decisions', async () => { await context.evidence.json('decisions', {cases, observations}) })
    const driver = await MachineDriver.open(context, 'evals/fixtures/classifier-probe.yaml')
    for (const item of cases) {
      const execution = await driver.start({target: 'gen_ui', value: item.value}, item.id)
      const view = await driver.wait(execution)
      await context.evidence.json('cases/' + item.id, view)
      const actual: Json = view.outcome?.status === 'completed'
        ? readCompiledSource((view.outcome.content as {value: Json}).value).source.definition.name : view.outcome?.content ?? null
      observations.push({id: item.id, execution, status: view.outcome?.status ?? view.status, expected: item.expected, actual})
    }
  },
  graders: [trajectory, {id: 'guide-choices', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: Case[]; observations: Observation[]}>('decisions')
    const failed = result.observations.filter(item => item.status !== 'completed' || !isDeepStrictEqual(item.actual, item.expected))
    return {status: result.observations.length === result.cases.length && !failed.length ? 'pass' : 'fail',
      explanation: `${result.cases.length - failed.length}/${result.cases.length} requests chose the expected UI guide`
        + (failed.length ? '; failed: ' + failed.map(item => `${item.id} (expected ${item.expected}, chose ${JSON.stringify(item.actual)})`).join('; ') : '') + '.',
      evidence: ['decisions'], metrics: {expected: result.cases.length, matched: result.cases.length - failed.length}}
  }}],
})
