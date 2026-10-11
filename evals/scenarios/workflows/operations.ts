import assert from 'node:assert/strict'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {deliver, openBuilder} from '../agent-builder/deliver.ts'
import {invokeWorkflow} from './support.ts'
import type {Json} from '../../../machine/memory/value.ts'

type Event = {id: string; item: string; delta: number}
type Ledger = {accepted: string[]; rejected: string[]; duplicates: string[]; balances: {item: string; quantity: number}[]; explanation: string; low?: string[]}
export function ledgerOracle(events: readonly Event[], quantities: Map<string, number>, seen: Set<string>) {
  const accepted: string[] = [], rejected: string[] = [], duplicates: string[] = []
  for (const event of events) {
    if (seen.has(event.id)) {duplicates.push(event.id); continue}
    const next = (quantities.get(event.item) ?? 0) + event.delta
    if (!Number.isSafeInteger(event.delta) || next < 0) {rejected.push(event.id); continue}
    quantities.set(event.item, next); seen.add(event.id); accepted.push(event.id)
  }
  return {accepted, rejected, duplicates, balances: [...quantities].sort(([a], [b]) => a.localeCompare(b)).map(([item, quantity]) => ({item, quantity}))}
}
export function operationsBatch(seed: number, round: number): Event[] {
  const events = Array.from({length: 48}, (_, index) => ({id: `event-${seed}-${round}-${index}`, item: `sku-${String((index * 7 + round) % 17).padStart(2, '0')}`,
    delta: (index * 13 + seed + round) % 19 + 1}))
  return [...events, events[3]!, {id: `negative-${round}`, item: 'never-stocked', delta: -1},
    {id: `fraction-${round}`, item: 'never-stocked', delta: 0.5}]
}
const goal = `Build and install stock_ledger, a durable inventory operations agent. Input {events: [{id: string, item: string, delta: number}]}. Process events in input order. Item balances initially zero. Accept integer deltas only when the resulting balance is nonnegative. A previously accepted event ID is a duplicate regardless of its new payload, across calls and host restarts. Rejected IDs are not remembered. Return {accepted: [IDs], rejected: [IDs], duplicates: [IDs], balances: [{item, quantity}], explanation: string}; preserve input order within the three ID lists, and sort all known balances lexically by item. Empty events is a read, with no mutation. Use deterministic code for accounting and a native generation routine for a brief explanation of the computed outcome. Shared State owns the ledger. Concurrent invocations must not lose accepted events or accept one ID twice. Use ordinary CAS, with original inputs preserved on conflict. Do not perform external writes before winning the State update. Leave production state empty on delivery. Install the agent and independently verify duplicates, invalid deltas, restart and concurrency. No UI or conversation is required.`

export default scenario({id: 'workflow-operations', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 7200000, evidenceBytes: 1073741824,
  assessmentTimeoutMs: 180000,
  description: 'Builder creates and revises a durable inventory agent; 500+ unseen events, duplicate submissions, concurrent writers, model explanations and three host reopenings are checked independently.',
  async run(context) {
    const seed = Number(context.input.seed ?? 1)
    assert.ok(Number.isSafeInteger(seed) && seed >= 1 && seed <= 1000000)
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    let conversation = await openBuilder(context, driver)
    const first = await deliver(context, driver, conversation, 'create', goal, 'stock_ledger')
    const quantities = new Map<string, number>(), seen = new Set<string>(), checks: string[] = []
    const check = async (events: Event[], request: string, root = first.root, entry = first.entry) => {
      const expected = ledgerOracle(events, quantities, seen)
      const {value, calls} = await invokeWorkflow(context, driver, root, entry, {events}, request)
      const actual = value as Ledger
      for (const key of ['accepted', 'rejected', 'duplicates', 'balances'] as const) assert.deepEqual(actual[key], expected[key], request + ': ' + key)
      assert.ok(calls.includes('generate') && actual.explanation.length > 10, 'Explanation must use recorded inference over real accounting')
      checks.push(request)
      return actual
    }
    await check([], 'empty-delivery')
    for (let round = 0; round < 8; round++) {
      if (round === 3 || round === 6) await driver.reopen()
      await check(operationsBatch(seed, round), 'batch-' + round)
      await check(operationsBatch(seed, round).map(event => seen.has(event.id) ? {...event, delta: event.delta + 999} : event), 'duplicate-' + round)
    }
    // Two disjoint batches have the same deterministic final state regardless of
    // interleaving. A shared ID tests exactly one acceptance without prescribing a winner.
    const shared = {id: `shared-${seed}`, item: 'concurrent', delta: 7}
    const batches = [operationsBatch(seed, 80).slice(0, 48), operationsBatch(seed, 81).slice(0, 48)].map(events => [...events, shared])
    const results = await Promise.all(batches.map((events, index) => invokeWorkflow(context, driver, first.root, first.entry, {events}, 'concurrent-' + index)))
    const accepted = results.flatMap(({value}) => (value as Ledger).accepted)
    assert.equal(accepted.length, 97); assert.equal(new Set(accepted).size, 97)
    assert.equal(results.flatMap(({value}) => (value as Ledger).duplicates).filter(id => id === shared.id).length, 1)
    for (const batch of batches) ledgerOracle(batch, quantities, seen)
    checks.push('concurrent-0', 'concurrent-1')
    await check([], 'after-concurrency')
    conversation = await openBuilder(context, driver)
    const revised = await deliver(context, driver, conversation, 'revise', `Revise the installed stock_ledger. Keep every saved balance and accepted event ID. Add optional input minimums: [{item: string, quantity: integer}]. Every result adds low: [item IDs] for requested items whose current balance is strictly below its minimum, sorted lexically. An absent item has balance zero. Keep all previous behavior. Verify the revised preparation and install it without resetting State or replaying previous events.`, 'stock_ledger')
    assert.notEqual(revised.root, first.root)
    await driver.reopen()
    const minimums = [{item: 'absent', quantity: 1}, {item: 'concurrent', quantity: 8}, {item: 'sku-00', quantity: 0}]
    const {value} = await invokeWorkflow(context, driver, revised.root, revised.entry, {events: [], minimums} as Json, 'revised')
    assert.deepEqual((value as Ledger).balances, ledgerOracle([], quantities, seen).balances)
    assert.deepEqual((value as Ledger).low, ['absent', 'concurrent'])
    checks.push('revised')
    await check([], 'old-preparation-retained')
    await context.evidence.json('acceptance', {passed: true, seed, checks, accepted: seen.size, first, revised})
  },
  graders: [trajectory, {id: 'operations-acceptance', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; seed: number; checks: string[]; accepted: number}>('acceptance')
    return {status: result.passed && result.accepted >= 480 && result.checks.length >= 22 ? 'pass' : 'fail',
      explanation: 'Unseen deterministic accounting, idempotence, concurrent writers, preserved revision and original preparation were verified through public invocations. Full History retains native model explanations.',
      evidence: ['acceptance', 'create/work', 'revise/work', ...result.checks.map(name => 'runs/' + name)], metrics: {events: result.accepted, checks: result.checks.length, seed: result.seed}}
  }}],
})
