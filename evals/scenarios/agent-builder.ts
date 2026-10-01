import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'

export default scenario({
  id: 'agent-builder', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 1200000, evidenceBytes: 536870912,
  description: 'Build, independently verify, install and revise an agent through the shipped Agent Builder conversation; old work must retain its original behavior.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'assemblies/agent-builder.yaml')
    const agent = (await driver.api.info(context.signal)).agents.find(item => item.name === 'agent_builder')
    assert.ok(agent)
    const conversation = await driver.api.openAgent(agent.id, context.signal)
    driver.track(conversation)
    const build = async (id: string, goal: string) => {
      const prior = new Set((await driver.api.calls(conversation, context.signal)).calls.map(call => call.id))
      await context.evidence.json(id + '/input', {goal})
      await driver.api.send(conversation, {id, content: goal}, context.signal)
      let work: any
      await driver.wait(conversation, view => {
        assert.equal(view.outcome, null, 'Builder conversation terminated unexpectedly')
        return view.status === 'idle' && view.calls.some(call => !prior.has(call.id) && call.target?.definition.name === 'develop' && call.outcome)
      })
      const trace = await driver.api.calls(conversation, context.signal)
      work = trace.calls.find(call => !prior.has(call.id) && call.name === 'develop')
      await context.evidence.json(id + '/work', work ?? null)
      assert.equal(work?.outcome?.status, 'completed', JSON.stringify(work?.outcome))
      assert.equal(work.outcome.content.done, true, JSON.stringify(work.outcome.content))
      assert.ok(!trace.calls.some(call => call.name === 'task'), 'Builder must own its focused workflow')
      const report = work.outcome.content.report
      assert.equal(report.installed.length, 1)
      return report.selections[0] as {id: string; version: number; root: string}
    }
    const check = async (root: string, request: string, expected: string) => {
      const execution = await driver.invoke(root, 'title_helper', '  Berry works  ', request)
      const result = await driver.wait(execution)
      await context.evidence.json(request, result)
      assert.deepEqual(result.outcome, {status: 'completed', content: expected})
    }
    const first = await build('create', 'Create and install a small agent named title_helper. It accepts a plain string, trims surrounding whitespace and returns that text in uppercase, prefixed with exactly NOTE: and one space. Use deterministic code for this text operation. It needs no conversation or graphical interface. Verify it before delivery.')
    await check(first.root, 'first-use', 'NOTE: BERRY WORKS')
    const second = await build('revise', 'Revise the same title_helper agent: change the prefix to exactly TITLE: followed by one space. Preserve trimming and uppercase conversion. Update its existing installed entry, and verify the revision.')
    assert.equal(first.id, second.id, 'A revision updates the same selected entry')
    assert.notEqual(first.root, second.root)
    await check(second.root, 'revised-use', 'TITLE: BERRY WORKS')
    await check(first.root, 'retained-use', 'NOTE: BERRY WORKS')
    await driver.reopen()
    await check(second.root, 'restored-use', 'TITLE: BERRY WORKS')
    await context.evidence.json('acceptance', {passed: true, first, second})
  },
  graders: [trajectory, {id: 'builder-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'Real model-directed construction and revision, selection continuity, retained old behavior and restart were checked through the public machine API.',
      evidence: ['create/work', 'revise/work', 'first-use', 'revised-use', 'retained-use', 'restored-use', 'acceptance']}
  }}],
})
