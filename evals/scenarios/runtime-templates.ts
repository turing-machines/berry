import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'

export default scenario({
  id: 'runtime-templates', version: '1', boundary: 'api', modelMode: 'live',
  description: 'Five independent roots share exact caller inputs, newly produced plan outputs and instance State with generation and Jev through recorded template reads.',
  timeoutMs: 900000, evidenceBytes: 134217728,
  async run(context) {
    const driver = await MachineDriver.open(context, 'evals/fixtures/runtime-templates.yaml')
    const results: {id: string; marker: string}[] = []
    for (let index = 0; index < 5; index++) {
      const marker = 'BERRY_TEMPLATE_' + index
      const id = await driver.start({marker, privateNote: 'Not selected for inference'}, 'template-' + index)
      const view = await driver.wait(id)
      await context.evidence.json('cases/' + index, view)
      assert.deepEqual(view.outcome, {status: 'completed', content: {text: marker, decision: 'match'}})
      const trace = await driver.api.calls(id, context.signal)
      await context.evidence.json('traces/' + index, trace)
      const reads = trace.calls.filter(call => call.name === "machine.context.read")
      assert.equal(reads.length, 2)
      for (const read of reads) {
        assert.equal(read.status, 'completed')
        // The activity listing deliberately omits successful Tool payloads.
        // Inspect the exact owning execution for the retained read outcome.
        const owner = await driver.api.inspect(read.executionId, context.signal)
        const outcome = owner.calls.find(call => call.id === read.id)!.outcome!
        assert.equal(outcome.status, 'completed')
        assert.equal((outcome.content as {values: Record<string, unknown>}).values['$.parent.input.marker'], marker)
        assert.ok(!JSON.stringify(outcome).includes('Not selected for inference'))
        await context.evidence.json('reads/' + index + '/' + owner.target.definition.name, outcome)
      }
      results.push({id, marker})
    }
    await driver.reopen()
    for (const result of results) {
      const view = await driver.api.inspect(result.id, context.signal)
      assert.deepEqual(view.outcome, {status: 'completed', content: {text: result.marker, decision: 'match'}})
    }
    await context.evidence.json('acceptance', {passed: true, results})
  },
  graders: [trajectory, {id: 'selected-data', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; results: unknown[]}>('acceptance')
    return {status: result.passed && result.results.length === 5 ? 'pass' : 'fail',
      explanation: 'Five independent live generation/classification compositions selected exact caller, completed-call and instance data and retained their results across reopening. This is an API mechanism witness, not arbitrary application or desktop acceptance.',
      evidence: ['acceptance', ...Array.from({length: 5}, (_, index) => 'traces/' + index)]}
  }}],
})
