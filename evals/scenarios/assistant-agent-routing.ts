import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {buildComposition} from '../../native/build.ts'
import {assertSemanticDelivery} from '../fixtures/semantic-delivery.ts'

export default scenario({id: 'assistant-agent-routing', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'The complete shipped Assistant routes an original planning request to the real selected Agent Builder and continues that same work after reopening.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'assemblies/assistant/machine.yaml')
    const info = await driver.api.info(context.signal)
    await context.evidence.json('declarations', info.agents)
    const reader = buildComposition([{path: 'observe.md', content: "---\nname: observe\ndescription: Read supplied machine declarations and resources.\nlanguage: javascript\ntools: [machine.catalog.read]\n---\nexport default async function (_, tools) { return tools[\"machine.catalog.read\"]({select:[\"$.machine.summary\",\"$.machine.agents\",\"$.machine.resources.models\",\"$.machine.software.harnesses\"]}) }"}], 'observe', [], ["machine.catalog.read"])
    const admitted = await driver.api.admit(reader, context.signal)
    const prepared = await driver.api.prepare(admitted, ["machine.catalog.read"], context.signal)
    const observation = await driver.invoke(prepared.root, 'observe', {}, 'inventory')
    const inventory = await driver.wait(observation)
    assert.equal(inventory.outcome?.status, 'completed')
    await context.evidence.json('machine-inventory', inventory.outcome!.content)
    const agent = info.agents.find(item => item.name === 'assistant')!
    const id = await driver.api.openAgent(agent.id, context.signal)
    driver.track(id)
    const ask = async (name: string, content: string) => {
      const prior = new Set((await driver.api.calls(id, context.signal)).calls.map(call => call.id))
      let page = await driver.api.read(id, 0, context.signal)
      while (page.more) page = await driver.api.read(id, page.cursor, context.signal)
      const cursor = page.cursor
      await context.evidence.json('requests/' + name, {content})
      await driver.api.send(id, {id: name, content}, context.signal)
      await driver.wait(id, view => {
        assert.equal(view.outcome, null)
        return view.status === 'idle' && view.ports[id]!.records.some(record => record.direction === 'output' && record.sequence > cursor)
      })
      const trace = await driver.api.calls(id, context.signal)
      const added = trace.calls.filter(call => !prior.has(call.id))
      await context.evidence.json('calls/' + name, added)
      const routed = added.filter(call => call.name === 'route_request' && call.outcome?.status === 'completed')
        .map(call => call.outcome!.content as {decision?: string; executionId?: string})
      const receipt = routed.find(item => ['start', 'continue'].includes(item.decision ?? ''))
      assert.ok(receipt?.executionId, 'The actual Assistant must delegate through its router')
      assert.equal(added.filter(call => call.name === "machine.execution.start").length, name === 'plan' ? 1 : 0)
      driver.track(receipt.executionId)
      const peer = await driver.wait(receipt.executionId, view => view.status === 'idle' || view.outcome !== null)
      assert.equal(peer.target.definition.name, 'agent_builder')
      assert.equal(peer.outcome, null)
      const records = await driver.api.read(receipt.executionId, 0, context.signal)
      await context.evidence.json('peer/' + name, records)
      const opening = await driver.api.calls(receipt.executionId, context.signal)
      const route = added.find(call => call.name === 'route_request' && call.outcome?.status === 'completed')!
      const handoff = route.args as {message: string}
      const received = name === 'plan' ? opening.input : records.records.findLast(record => record.direction === 'input')?.content
      assertSemanticDelivery(received, handoff.message, content)
      return receipt
    }
    const first = await ask('plan', 'Have the available agent-development specialist plan a new note-formatting agent. Discuss requirements only; do not create files, build, install or edit anything.')
    await driver.reopen()
    const next = await ask('revise', 'Ask the same specialist to include a lowercase option in that note-formatting plan. Continue discussing requirements only; do not create files, build, install or edit anything.')
    assert.equal(next.decision, 'continue')
    assert.equal(next.executionId, first.executionId)
    await context.evidence.json('result', {passed: true, assistant: id, recipient: first.executionId, sameInstanceAfterRestart: true})
  },
  graders: [trajectory, {id: 'real-agent-routing', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('result')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'Actual shipped Assistant and Agent Builder: one new independent instance, unchanged input and same-instance continuation after restart.',
      evidence: ['declarations', 'calls/plan', 'peer/plan', 'calls/revise', 'peer/revise', 'result', 'history.bundle']}
  }}],
})
