import assert from 'node:assert/strict'
import type {TrialContext} from '../../scenario.ts'
import type {MachineDriver} from '../../drivers/machine.ts'

export type Delivery = Readonly<{id: string; version: number; root: string; checkpoints: number}>

type Work = {name?: string | null; target?: {definition: {name: string}} | null; outcome?: {status: string; content?: unknown} | null}
const continuation = (call: Work) => ['develop', 'resume'].includes(call.name ?? call.target?.definition.name ?? '')
// A develop call ends at a checkpoint as a failed or deadline outcome naming its
// position; a resume call reports the next checkpoint as a completed value.
const checkpoint = (call: Work) => {
  const content = call.outcome?.content as {reason?: string; position?: string; status?: string} | null
  return !!content && typeof content === 'object' && (call.outcome!.status === 'deadline' && !!content.position
    || call.outcome!.status === 'failed' && typeof content.reason === 'string' && content.reason.startsWith('Call allowance exhausted')
    || call.outcome!.status === 'completed' && content.status === 'checkpoint')
}
const result = (call: Work) => {
  const content = call.outcome?.content as {status?: string; result?: unknown; outcome?: {status: string; content?: unknown}} | null
  if ((call.name ?? call.target?.definition.name) !== 'resume') return call.outcome
  return content?.status === 'completed' ? {status: 'completed', content: content.result} : content?.outcome ?? call.outcome
}

// One development request through the shipped builder conversation. A delivered
// development ends with the installation receipt of its accepted candidate; the
// receipt is a claim until the machine lists that preparation under the launcher.
// Long work may pass through checkpoints: a call that ended at its allowance is
// continued by a resume call at the same position; the last call carries the result.
export async function deliver(context: TrialContext, driver: MachineDriver, conversation: string, id: string, goal: string, launcher: string): Promise<Delivery> {
  const prior = new Set((await driver.api.calls(conversation, context.signal)).calls.map(call => call.id))
  await context.evidence.json(id + '/input', {goal})
  await driver.api.send(conversation, {id, content: goal}, context.signal)
  await driver.wait(conversation, view => {
    assert.equal(view.outcome, null, 'Builder conversation terminated unexpectedly')
    const continuations = view.calls.filter(call => !prior.has(call.id) && continuation(call))
    return view.status === 'idle' && continuations.length > 0 && continuations.every(call => call.outcome) && !checkpoint(continuations.at(-1)!)
  })
  const trace = await driver.api.calls(conversation, context.signal)
  const continuations = trace.calls.filter(call => !prior.has(call.id) && continuation(call))
  const work = continuations.at(-1)
  await context.evidence.json(id + '/work', {checkpoints: continuations.slice(0, -1), final: work ?? null})
  assert.ok(continuations.slice(0, -1).every(checkpoint), 'Every continuation before the last ended at a checkpoint')
  assert.equal(continuations.filter(call => call.name === 'develop').length, 1, 'One develop call; checkpoints continue through resume')
  const outcome = result(work!)
  assert.equal(outcome?.status, 'completed', JSON.stringify(work?.outcome))
  assert.ok(!trace.calls.some(call => call.name === 'task'), 'Builder must own its focused workflow')
  const receipt = outcome!.content as {id: string; version: number; root: string; preparation: string; launcher: string | null}
  assert.equal(receipt.launcher, launcher, JSON.stringify(outcome!.content))
  const listed = (await driver.api.info(context.signal)).agents.filter(item => item.name === launcher)
  await context.evidence.json(id + '/agents', listed)
  assert.deepEqual(listed.map(item => item.selection?.preparation), [receipt.preparation], 'The delivered preparation is the one installed launcher entry')
  return {id: receipt.id, version: receipt.version, root: receipt.preparation, checkpoints: continuations.length - 1}
}

export async function openBuilder(context: TrialContext, driver: MachineDriver): Promise<string> {
  const agent = (await driver.api.info(context.signal)).agents.find(item => item.name === 'agent_builder')
  assert.ok(agent)
  const conversation = await driver.api.openAgent(agent.id, context.signal)
  driver.track(conversation)
  return conversation
}
