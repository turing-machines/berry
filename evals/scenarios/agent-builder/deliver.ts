import assert from 'node:assert/strict'
import type {TrialContext} from '../../scenario.ts'
import type {MachineDriver} from '../../drivers/machine.ts'

export type Delivery = Readonly<{id: string; version: number; root: string}>

// One development request through the shipped builder conversation. A delivered
// development ends with the installation receipt of its accepted candidate; the
// receipt is a claim until the machine lists that preparation under the launcher.
export async function deliver(context: TrialContext, driver: MachineDriver, conversation: string, id: string, goal: string, launcher: string): Promise<Delivery> {
  const prior = new Set((await driver.api.calls(conversation, context.signal)).calls.map(call => call.id))
  await context.evidence.json(id + '/input', {goal})
  await driver.api.send(conversation, {id, content: goal}, context.signal)
  await driver.wait(conversation, view => {
    assert.equal(view.outcome, null, 'Builder conversation terminated unexpectedly')
    return view.status === 'idle' && view.calls.some(call => !prior.has(call.id) && call.target?.definition.name === 'develop' && call.outcome)
  })
  const trace = await driver.api.calls(conversation, context.signal)
  const work = trace.calls.find(call => !prior.has(call.id) && call.name === 'develop')
  await context.evidence.json(id + '/work', work ?? null)
  assert.equal(work?.outcome?.status, 'completed', JSON.stringify(work?.outcome))
  assert.ok(!trace.calls.some(call => call.name === 'task'), 'Builder must own its focused workflow')
  const receipt = work.outcome.content as {id: string; version: number; root: string; preparation: string; launcher: string | null}
  assert.equal(receipt.launcher, launcher, JSON.stringify(work.outcome.content))
  const listed = (await driver.api.info(context.signal)).agents.filter(item => item.name === launcher)
  await context.evidence.json(id + '/agents', listed)
  assert.deepEqual(listed.map(item => item.selection?.preparation), [receipt.preparation], 'The delivered preparation is the one installed launcher entry')
  return {id: receipt.id, version: receipt.version, root: receipt.preparation}
}

export async function openBuilder(context: TrialContext, driver: MachineDriver): Promise<string> {
  const agent = (await driver.api.info(context.signal)).agents.find(item => item.name === 'agent_builder')
  assert.ok(agent)
  const conversation = await driver.api.openAgent(agent.id, context.signal)
  driver.track(conversation)
  return conversation
}
