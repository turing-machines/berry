import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {deliver, openBuilder, type Delivery} from './agent-builder/deliver.ts'

export default scenario({
  id: 'agent-builder', version: '3', boundary: 'api', modelMode: 'live',
  timeoutMs: 1200000, evidenceBytes: 536870912,
  description: 'Build, independently verify, install and revise an agent through the shipped Agent Builder conversation; old work must retain its original behavior.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    const conversation = await openBuilder(context, driver)
    const check = async (delivery: Delivery, request: string, expected: string) => {
      const execution = await driver.invoke(delivery.root, delivery.entry, '  Berry works  ', request)
      const result = await driver.wait(execution)
      await context.evidence.json(request, result)
      assert.deepEqual(result.outcome, {status: 'completed', content: expected})
    }
    const first = await deliver(context, driver, conversation, 'create', 'Create and install a small agent named title_helper. It accepts a plain string, trims surrounding whitespace and returns that text in uppercase, prefixed with exactly NOTE: and one space. Use deterministic code for this text operation. It needs no conversation or graphical interface. Verify it before delivery.', 'title_helper')
    await check(first, 'first-use', 'NOTE: BERRY WORKS')
    const second = await deliver(context, driver, conversation, 'revise', 'Revise the same title_helper agent: change the prefix to exactly TITLE: followed by one space. Preserve trimming and uppercase conversion. Update its existing installed entry, and verify the revision.', 'title_helper')
    assert.equal(first.id, second.id, 'A revision updates the same selected entry')
    assert.notEqual(first.root, second.root)
    await check(second, 'revised-use', 'TITLE: BERRY WORKS')
    await check(first, 'retained-use', 'NOTE: BERRY WORKS')
    await driver.reopen()
    await check(second, 'restored-use', 'TITLE: BERRY WORKS')
    await context.evidence.json('acceptance', {passed: true, first, second})
  },
  graders: [trajectory, {id: 'builder-delivery', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'Real model-directed construction and revision, selection continuity, retained old behavior and restart were checked through the public machine API.',
      evidence: ['create/work', 'create/agents', 'revise/work', 'revise/agents', 'first-use', 'revised-use', 'retained-use', 'restored-use', 'acceptance']}
  }}],
})
