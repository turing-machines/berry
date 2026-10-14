import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../../scenario.ts'
import {MachineDriver} from '../../drivers/machine.ts'
import {trajectory} from '../../graders/trajectory.ts'
import {openBuilder, agentEntry} from '../agent-builder/deliver.ts'
import {checkpointSources} from '../agent-builder/checkpoints.ts'
import {invoiceAcceptance, invoiceGoal, invoiceSamples} from './invoice-intake.ts'

// Unattended work: the user leaves, the conversation hands the checkpoint to a
// schedule through handoff, and occurrences of continue_development carry the
// work record in shared State to delivery, each continuing at the recorded
// position. The scenario drives the occurrences itself at evaluation speed
// instead of waiting ten minutes between them; the schedule's existence, root,
// entry and input are checked as handoff created them, and the delivered
// workflow passes the invoice acceptance.
type Schedule = {id: string; status: string; executionId?: string; configuration: {name: string; entry: string; root: {$ref: string}; input?: {goal?: string; key?: string}}}
const goal = invoiceGoal + '\nI am leaving now and will not answer for a day: continue this work unattended through a schedule, tell me its name, and do not wait for me.'

export default scenario({
  id: 'workflow-unattended', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 3600000, evidenceBytes: 536870912,
  description: 'The builder conversation hands a long invoice-intake development to a schedule; occurrences continue the State work record to delivery, and the installed workflow passes the invoice acceptance.',
  async run(context) {
    const driver = await MachineDriver.open(context, checkpointSources(64, context.directory).assembly)
    await invoiceSamples(context)
    const conversation = await openBuilder(context, driver)
    await context.evidence.json('create/input', {goal})
    await driver.api.send(conversation, {id: 'create', content: goal}, context.signal)
    // The conversation reaches its first checkpoint and hands over: a schedule of the continuation appears.
    const schedules = async () => ((await driver.api.resource('schedules', context.signal)) as {items: Schedule[]}).items
      .filter(item => item.configuration.entry === 'continue_development')
    const deadline = Date.now() + 1500000
    let handed: Schedule[] = []
    while (!(handed = await schedules()).length) {
      assert.equal((await driver.api.calls(conversation, context.signal)).executionId, conversation)
      assert.ok(Date.now() < deadline, 'The conversation created no continuation schedule')
      await delay(2000, undefined, {signal: context.signal})
    }
    await context.evidence.json('schedule', handed)
    assert.equal(handed.length, 1, 'One schedule continues one work')
    const schedule = handed[0]!
    assert.equal(schedule.status, 'active')
    const key = schedule.configuration.input?.key
    assert.ok(key && key.startsWith('development:'), 'The work record key names the work: ' + key)
    assert.equal(schedule.configuration.name, key, 'The schedule carries the name of the work record')
    // The record was written by handoff from the exact checkpoint: the goal word for word, a position and its input.
    const calls = (await driver.api.calls(conversation, context.signal)).calls
    const handoffs = calls.filter(call => call.name === 'handoff'), develops = calls.filter(call => call.name === 'develop')
    await context.evidence.json('handoff', handoffs)
    assert.equal(handoffs.length, 1, 'One handoff of one work')
    assert.ok(develops.length >= 1)
    const record = (handoffs[0]!.outcome?.content as {checkpoint?: {position: string; input: {goal?: string}}} | undefined)?.checkpoint
    assert.ok(record && ['develop', 'verify', 'evaluate', 'conclude'].includes(record.position), JSON.stringify(handoffs[0]!.outcome))
    // The conversation may keep the sentence addressed to itself out of the goal; from the develop call on, the machine passes the goal exactly.
    assert.equal(record.input.goal, (develops.at(-1)!.args as {goal: string}).goal, 'The checkpoint carries the goal the develop call received, word for word')
    assert.ok(record.input.goal!.includes(invoiceGoal), 'The goal holds every requirement of the workflow')
    // Drive the occurrences here: pause the ten-minute cadence and run them back to back.
    // The machine may already have admitted the first occurrence; one continuation at a time.
    const realCadence = context.input.cadence === 'real'
    if (!realCadence) await driver.api.resource('schedules', context.signal, {action: 'pause', id: schedule.id})
    const occurrences: unknown[] = []
    let delivered = false
    const note = async (round: number | string, view: {outcome?: {status: string; content?: unknown} | null}) => {
      const result = view.outcome?.content as {status?: string; detail?: string} | undefined
      occurrences.push({round, outcome: view.outcome})
      await context.evidence.json('occurrences/' + round, {round, outcome: view.outcome})
      assert.equal(view.outcome?.status, 'completed', `occurrence ${round}: ${JSON.stringify(view.outcome)}`)
      assert.ok(['continued', 'delivered'].includes(result?.status ?? ''), `occurrence ${round} reported ${JSON.stringify(result)}`)
      delivered = result?.status === 'delivered'
    }
    if (realCadence) {
      // Observe the real Schedules owner and real wall clock. No direct invoke,
      // cadence acceleration or model-written completion claim substitutes for
      // a scheduled execution. Preserve each observed occurrence and receipt.
      const seen = new Set<string>()
      while (!delivered) {
        context.signal.throwIfAborted()
        const current = (await schedules()).find(item => item.id === schedule.id)
        assert.ok(current, 'The continuation schedule disappeared')
        if (current.executionId && !seen.has(current.executionId)) {
          seen.add(current.executionId)
          driver.track(current.executionId)
          await context.evidence.json('schedule-observations/' + seen.size, {at: Date.now(), schedule: current})
          await note('scheduled-' + seen.size, await driver.wait(current.executionId))
        } else await delay(1000, undefined, {signal: context.signal})
      }
    } else {
      if (schedule.executionId) await note('scheduled', await driver.wait(schedule.executionId))
      for (let round = 1; round <= 24 && !delivered; round++) {
        const id = await driver.invoke(schedule.configuration.root.$ref, 'continue_development', {key}, 'occurrence-' + round)
        await note(round, await driver.wait(id))
      }
    }
    await context.evidence.json('occurrences', occurrences)
    assert.ok(delivered, 'The occurrences did not reach delivery')
    // The conversation's own develop call usually reaches its checkpoint with the candidate built, so one
    // occurrence, continuing at verify, can deliver within 64 calls; more occurrences mean more checkpoints.
    assert.ok(occurrences.length >= 1)
    const listed = (await driver.api.info(context.signal)).agents.filter(item => item.name === 'invoice_intake')
    await context.evidence.json('agents', listed)
    assert.equal(listed.length, 1, 'The delivered workflow is installed under its launcher')
    const root = listed[0]!.selection?.preparation
    assert.ok(root)
    await invoiceAcceptance(context, driver, {id: 'invoice_intake', version: 0, root, entry: await agentEntry(driver, root, 'invoice_intake', context.signal), checkpoints: occurrences.length - 1})
    await context.evidence.json('continuation', {occurrences: occurrences.length, cadence: realCadence ? 'real' : 'driven'})
  },
  graders: [trajectory, {id: 'unattended-delivery', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    const continuation = await evidence.json<{occurrences: number}>('continuation')
    return {status: result.passed && continuation.occurrences >= 1 ? 'pass' : 'fail',
      explanation: `The conversation handed the work to a schedule; ${continuation.occurrences} occurrences continued the State record to delivery, and the installed workflow passed the invoice acceptance.`,
      evidence: ['create/input', 'schedule', 'handoff', 'occurrences', 'agents', 'runs/first', 'runs/second', 'runs/restored', 'acceptance']}
  }}],
})
