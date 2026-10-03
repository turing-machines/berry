import {test} from 'node:test'
import assert from 'node:assert/strict'
import {builderMachine, candidate, observation} from './fixtures/agent-builder.ts'

const goal = 'Create and install delivered_sample. It returns the supplied text. Preserve this exact request.'

test('an accepted decision installs the exact proposed selection and the conversation receives its receipt', async t => {
  let root = ''
  const run = await builderMachine(t, {
    develop: () => ({answer: candidate({id: 'sample', version: 0, root})}),
    verify: () => ({answer: observation('passed', 'Started the prepared candidate with abc and read abc. EVIDENCE-1')}),
    evaluate: ['accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed')
  const receipt = outcome.content as {id: string; launcher: string; preparation: string; version: number}
  assert.deepEqual({id: receipt.id, launcher: receipt.launcher, preparation: receipt.preparation}, {id: 'sample', launcher: 'delivered_sample', preparation: root})
  const installs = run.installs()
  assert.equal(installs.length, 1)
  assert.deepEqual(await run.machine.value(installs[0]!.args!), {id: 'sample', version: 0, root}, 'The machine passes the proposed selection unchanged')
  assert.deepEqual(run.machine.selections.map(item => item.id), ['agent_builder', 'sample'])
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'evaluate'])
  const decision = run.seen.find(item => item.role === 'evaluate')!.text
  assert.ok(decision.includes('Preserve this exact request.') && decision.includes('EVIDENCE-1') && decision.includes(root),
    'The classifier receives the goal, the candidate and the observation as the machine passed them')
})

test('a revise decision returns the candidate and its observation to the builder; nothing is installed before acceptance', async t => {
  let root = ''
  const run = await builderMachine(t, {
    develop: (round, text) => {
      if (round === 2) {
        assert.ok(text.includes('DEFECT-7') && text.includes('Preserve this exact request.'), 'The repair round sees the goal and the observed defect')
        assert.equal(run.installs().length, 0, 'A refused candidate was not installed')
      }
      return {answer: candidate({id: 'sample', version: 0, root})}
    },
    verify: round => ({answer: round === 1 ? observation('failed', 'Input abc returned ABC. DEFECT-7') : observation('passed', 'Input abc returned abc.')}),
    evaluate: ['revise', 'accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed')
  assert.equal((outcome.content as {launcher: string}).launcher, 'delivered_sample')
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'),
    ['develop', 'verify', 'evaluate', 'develop', 'verify', 'evaluate'])
  assert.equal(run.installs().length, 1)
})

test('an observe decision returns the same candidate to the observer with its earlier observation', async t => {
  let root = ''
  const run = await builderMachine(t, {
    develop: round => { assert.equal(round, 1, 'Missing evidence does not rebuild the candidate'); return {answer: candidate({id: 'sample', version: 0, root})} },
    verify: (round, text) => {
      if (round === 2) assert.ok(text.includes('PARTIAL-3') && text.includes(root), 'The observer continues from its earlier report on the same candidate')
      return {answer: round === 1 ? observation('not_observed', 'The candidate was not started yet. PARTIAL-3') : observation('passed', 'Input abc returned abc.')}
    },
    evaluate: ['observe', 'accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal((outcome.content as {launcher: string}).launcher, 'delivered_sample')
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'evaluate', 'verify', 'evaluate'])
})

test('blocked and complete decisions end with a report and install nothing', async t => {
  for (const [decision, selection, report] of [
    ['blocked', {id: 'sample', version: 0, root: 'sha256:' + 'c'.repeat(64)}, {done: false, summary: 'Stopped.', problems: ['No offered Tool can observe the visual requirement.']}],
    ['complete', null, {done: true, summary: 'Checked the existing agent.', problems: []}],
  ] as const) await t.test(decision, async t => {
    const run = await builderMachine(t, {
      develop: () => ({answer: candidate(selection)}),
      verify: () => ({answer: observation(decision === 'blocked' ? 'not_observed' : 'passed', 'OBSERVED-9')}),
      conclude: text => {
        assert.ok(text.includes(decision) && text.includes('OBSERVED-9') && text.includes('Preserve this exact request.'))
        return {answer: report}
      },
      evaluate: [decision],
    })
    const outcome = await run.ask(goal)
    assert.deepEqual(outcome, {status: 'completed', content: report})
    assert.equal(run.installs().length, 0)
    assert.deepEqual(run.machine.selections.map(item => item.id), ['agent_builder'])
    assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'evaluate', 'conclude'])
  })
})

test('a malformed candidate report is corrected by the builder before any observation', async t => {
  let root = ''
  const run = await builderMachine(t, {
    // The first answer omits the mandatory selection field; the output schema refuses it.
    develop: (_round, text) => text.includes('selection') && text.includes('Candidate retained.')
      ? {answer: candidate({id: 'sample', version: 0, root})} : {answer: {summary: 'Candidate retained.', artifacts: [], services: [], schedules: [], limitations: []}},
    verify: () => ({answer: observation('passed', 'Input abc returned abc.')}),
    evaluate: ['accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed')
  assert.equal(run.seen.filter(item => item.role === 'verify').length, 1, 'Only a valid candidate reaches the observer')
})
