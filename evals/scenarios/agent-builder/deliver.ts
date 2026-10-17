import assert from 'node:assert/strict'
import type {TrialContext} from '../../scenario.ts'
import type {MachineDriver} from '../../drivers/machine.ts'

export type Delivery = Readonly<{id: string; version: number; root: string; entry: string; checkpoints: number}>

// Public agent identities do not name implementation routines. Resolve only
// the exact delivered preparation, including when an older revision is tested.
export async function agentEntry(driver: Pick<MachineDriver, 'api'>, root: string, agent: string, signal: AbortSignal): Promise<string> {
  const preparation = (await driver.api.preparations(signal)).find(item => item.root === root)
  const entry = preparation?.agents[agent]?.entry
  assert.ok(entry && preparation!.installation.exports.some(item => item.name === entry), `Prepared agent ${agent} has no public entry in ${root}`)
  return entry
}

export type Work = {id?: string; name?: string | null; rejected?: boolean; target?: {definition: {name: string}} | null; outcome?: {status: string; content?: unknown} | null}
// A schema-rejected proposal is evidence, but never a second admitted worker.
export const continuation = (call: Work) => !call.rejected && ['develop', 'resume'].includes(call.name ?? call.target?.definition.name ?? '')
// A develop call ends at a checkpoint as a failed or deadline outcome naming its
// position; a resume call reports the next checkpoint as a completed value.
export const checkpoint = (call: Work) => {
  const content = call.outcome?.content as {reason?: string; position?: string; status?: string} | null
  return !!content && typeof content === 'object' && (call.outcome!.status === 'deadline' && !!content.position
    || call.outcome!.status === 'failed' && typeof content.reason === 'string' && content.reason.startsWith('Call allowance exhausted')
    || call.outcome!.status === 'completed' && content.status === 'checkpoint')
}
export const result = (call: Work) => {
  const content = call.outcome?.content as {status?: string; result?: unknown; outcome?: {status: string; content?: unknown}} | null
  if ((call.name ?? call.target?.definition.name) !== 'resume') return call.outcome
  return content?.status === 'completed' ? {status: 'completed', content: content.result} : content?.outcome ?? call.outcome
}
// The development's final outcome: that of the last continuation once none is
// pending and the last one is not a checkpoint; undefined while work continues.
export function developmentOutcome(calls: readonly Work[]): Work['outcome'] | undefined {
  const continuations = calls.filter(continuation)
  const last = continuations.at(-1)
  if (!last?.outcome || continuations.some(call => !call.outcome) || checkpoint(last)) return undefined
  return result(last)
}

// One development request through the shipped builder conversation. A delivered
// development ends with the installation receipt of its accepted candidate; the
// receipt is a claim until the machine lists that preparation under the launcher.
// Long work may pass through checkpoints: a call that ended at its allowance is
// continued by a resume call at the same position; the last call carries the result.
export async function deliver(context: TrialContext, driver: MachineDriver, conversation: string, id: string, goal: string, agent: string): Promise<Delivery> {
  const prior = new Set((await driver.api.calls(conversation, context.signal)).calls.map(call => call.id))
  await context.evidence.json(id + '/input', {goal})
  await driver.api.send(conversation, {id, content: goal}, context.signal)
  await driver.wait(conversation, view => {
    assert.equal(view.outcome, null, 'Builder conversation terminated unexpectedly')
    return view.status === 'idle' && developmentOutcome(view.calls.filter(call => !prior.has(call.id))) !== undefined
  })
  const trace = await driver.api.calls(conversation, context.signal)
  const continuations = trace.calls.filter(call => !prior.has(call.id) && continuation(call))
  const work = continuations.at(-1)
  await context.evidence.json(id + '/work', {checkpoints: continuations.slice(0, -1), final: work ?? null})
  assert.ok(continuations.slice(0, -1).every(checkpoint), 'Every continuation before the last ended at a checkpoint')
  assert.equal(continuations.filter(call => call.name === 'develop').length, 1, 'One develop call; checkpoints continue through resume')
  const outcome = developmentOutcome(trace.calls.filter(call => !prior.has(call.id)))
  assert.equal(outcome?.status, 'completed', JSON.stringify(work?.outcome))
  assert.ok(!trace.calls.some(call => call.name === 'task'), 'Builder must own its focused workflow')
  const receipt = outcome!.content as {id: string; version: number; root: string; preparation: string; agents: string[]}
  assert.ok(receipt.agents?.includes(agent), JSON.stringify(outcome!.content))
  const listed = (await driver.api.info(context.signal)).agents.filter(item => item.name === agent && item.selection?.id === receipt.id)
  await context.evidence.json(id + '/agents', listed)
  assert.deepEqual(listed.map(item => item.selection?.preparation), [receipt.preparation], 'The delivered preparation is the one installed launcher entry')
  const entry = await agentEntry(driver, receipt.preparation, agent, context.signal)
  await context.evidence.json(id + '/entry', {root: receipt.preparation, agent, entry})
  return {id: receipt.id, version: receipt.version, root: receipt.preparation, entry, checkpoints: continuations.length - 1}
}

export async function openBuilder(context: TrialContext, driver: MachineDriver): Promise<string> {
  const agent = (await driver.api.info(context.signal)).agents.find(item => item.name === 'agent-builder')
  assert.ok(agent)
  const {executionId: conversation} = await driver.api.openAgent(agent.id, context.signal)
  driver.track(conversation)
  return conversation
}
