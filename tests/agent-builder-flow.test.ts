import {test} from 'node:test'
import assert from 'node:assert/strict'
import {builderMachine, candidate, observation} from './fixtures/agent-builder.ts'
import type {Json} from '../machine/memory/value.ts'
import {mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {buildFile} from '../composition/build.ts'
import {modelCalls} from './fixtures/model-calls.ts'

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
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const receipt = outcome.content as {id: string; agents: string[]; preparation: string; version: number}
  assert.deepEqual({id: receipt.id, agents: receipt.agents, preparation: receipt.preparation}, {id: 'sample', agents: ['delivered-sample'], preparation: root})
  const installs = run.installs()
  assert.equal(installs.length, 1)
  assert.deepEqual(await run.machine.value(installs[0]!.args!), {id: 'sample', version: 0, root}, 'The machine passes the proposed selection unchanged')
  assert.deepEqual(run.machine.selections.map(item => item.id), [run.builder.id, 'sample'])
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
  assert.deepEqual((outcome.content as {agents: string[]}).agents, ['delivered-sample'])
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'),
    ['develop', 'verify', 'evaluate', 'develop', 'verify', 'evaluate'])
  assert.equal(run.installs().length, 1)
})

test('an incomplete observation continues the observer with its own report before any decision', async t => {
  let root = ''
  const run = await builderMachine(t, {
    develop: round => { assert.equal(round, 1, 'Missing evidence does not rebuild the candidate'); return {answer: candidate({id: 'sample', version: 0, root})} },
    verify: (round, text) => {
      if (round === 2) assert.ok(text.includes('PARTIAL-3') && text.includes(root), 'The observer continues from its earlier report on the same candidate')
      return {answer: round === 1 ? observation('not_observed', 'The candidate was not started yet. PARTIAL-3', 'incomplete') : observation('passed', 'Input abc returned abc.')}
    },
    evaluate: ['accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.deepEqual((outcome.content as {agents: string[]}).agents, ['delivered-sample'])
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'verify', 'evaluate'])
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
    assert.deepEqual(run.machine.selections.map(item => item.id), [run.builder.id])
    assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'evaluate', 'conclude'])
  })
})

test('a repair round that leaves the same requirement blocked ends as blocked without another observation', async t => {
  const blocked = {item: 'Generate the background video.', status: 'blocked', note: 'No offered Tool generates video.'}
  const report = {done: false, summary: 'Stopped.', problems: ['No offered Tool generates video.']}
  const run = await builderMachine(t, {
    develop: () => ({answer: {...candidate(null) as object, plan: [{item: 'The page plays a background video.', status: 'done'}, blocked]}}),
    verify: () => ({answer: observation('failed', 'The page plays a stock clip, not a generated one. BLOCKED-5')}),
    conclude: text => {
      assert.ok(text.includes('blocked') && text.includes('BLOCKED-5'), 'The report carries the decision and the last observation')
      return {answer: report}
    },
    evaluate: ['revise'],
  })
  const outcome = await run.ask(goal)
  assert.deepEqual(outcome, {status: 'completed', content: report})
  assert.deepEqual(run.seen.map(item => item.role).filter(role => role !== 'agent_builder'), ['develop', 'verify', 'evaluate', 'develop', 'conclude'])
  assert.equal(run.installs().length, 0)
})

test('a malformed candidate report is corrected by the builder before any observation', async t => {
  let root = ''
  const run = await builderMachine(t, {
    // A line of commentary beside a Tool call, then an answer that omits the
    // mandatory selection field; the output schema refuses it.
    develop: (_round, text) => text.includes('MALFORMED-ATTEMPT')
      ? {answer: candidate({id: 'sample', version: 0, root})}
      : text.includes('"role":"tool"') ? {answer: {summary: 'MALFORMED-ATTEMPT', artifacts: [], services: [], schedules: [], plan: [], limitations: []}}
      : {call: "computer.list_directory", args: {}, say: 'Checking the workspace first.'},
    verify: () => ({answer: observation('passed', 'Input abc returned abc. OBSERVED-ROW')}),
    evaluate: ['accepted'],
  })
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed')
  assert.equal(run.seen.filter(item => item.role === 'verify').length, 1, 'Only a valid candidate reaches the observer')
  // Tool-decision prose remains in its inference call. The conversation carries
  // the completed answer, never a position's structured or rejected report.
  const port = run.machine.inspect(run.conversation).ports[run.conversation]!
  const contents = await Promise.all(port.records.filter(record => record.direction === 'output' && record.kind === 'message').map(record => run.machine.value(record.content)))
  const completed = contents.flatMap(content => (content as any)?.type === 'response.completed' ? [(content as any).response.content] : [])
  assert.ok(!completed.includes('Checking the workspace first.'), JSON.stringify(completed))
  assert.ok((await Promise.all(run.machine.executions.map(execution => run.machine.details(execution.id)))).some(execution => JSON.stringify(execution.calls).includes('Checking the workspace first.')))
  const text = JSON.stringify(contents)
  assert.ok(!text.includes('MALFORMED-ATTEMPT') && !text.includes('OBSERVED-ROW') && !text.includes('"coverage"'), 'Structured values stay off the conversation port: ' + text.slice(0, 400))
})

test('a spent allowance ends at a checkpoint and the conversation continues at that position under a new one', async t => {
  let root = ''
  const calls = 17 // Includes recorded machine reads in the parent conversation.
  const run = await builderMachine(t, {
    // The builder lists the workspace until its allowance is nearly spent, then reports under the
    // final tool-free call. The observer has no call left: the chain checkpoints at verify, and the
    // continuation runs verify itself, with the exact input, never the builder again.
    develop: (round, _text, request) => {
      assert.equal(round, 1, 'The builder is not run again for a checkpoint at the observer')
      return request.tool_choice === 'none' ? {answer: candidate({id: 'sample', version: 0, root})} : {call: "computer.list_directory", args: {path: '.'}}
    },
    verify: () => ({answer: observation('passed', 'Started the prepared candidate with abc and read abc.')}),
    evaluate: ['accepted'],
  }, {calls})
  root = await run.sample()
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.deepEqual((outcome.content as {agents: string[]}).agents, ['delivered-sample'])
  const conversation = run.machine.inspect(run.conversation)
  const develops = conversation.calls.filter(call => call.target?.definition.name === 'develop')
  const resumes = conversation.calls.filter(call => call.target?.definition.name === 'resume')
  assert.equal(develops.length, 1)
  assert.equal(resumes.length, 1, 'The conversation continued once, through resume')
  const first = (await run.machine.details(develops[0]!.childId!))
  assert.equal(first.limits.calls, calls, 'The child allowance is the declared one, clamped to the caller')
  assert.equal(first.outcome!.status, 'failed')
  const checkpoint = first.outcome!.content as {reason: string; position: string; input: {goal: string; candidate: {plan: unknown[]}}}
  assert.equal(checkpoint.reason, 'Call allowance exhausted before inference')
  assert.equal(checkpoint.position, 'verify', 'The observer had no call left and returned its input')
  assert.equal(checkpoint.input.goal, goal)
  assert.ok(Array.isArray(checkpoint.input.candidate.plan))
  assert.deepEqual(await run.machine.value(resumes[0]!.args!), {call: develops[0]!.id}, 'The conversation passes only the call ID')
  const resumed = run.machine.inspect(resumes[0]!.childId!)
  const continued = resumed.calls.find(call => call.target?.definition.name === 'verify')!
  assert.deepEqual(await run.machine.value(continued.args!), checkpoint.input, 'The code continues the named position with the exact checkpoint input')
  const chain = run.machine.inspect(continued.childId!)
  assert.equal(chain.limits.calls, calls)
  assert.equal(chain.target.definition.name, 'verify', 'The continued chain starts at the observer')
  assert.equal(chain.position?.target.definition.name, "machine.package.select", 'and ends with the accepted installation')
  assert.deepEqual(await run.machine.outcome(resumes[0]!.outcome!), {status: 'completed', content: {status: 'completed', result: outcome.content}})
  assert.equal(run.installs().length, 1)
})

test('handoff records the exact checkpoint and schedules continue_development, whose occurrence continues at that position', async t => {
  let root = ''
  const run = await builderMachine(t, {
    develop: (round, _text, request) => {
      assert.equal(round, 1, 'The builder is not run again for a checkpoint at the observer')
      return request.tool_choice === 'none' ? {answer: candidate({id: 'sample', version: 0, root})} : {call: "computer.list_directory", args: {path: '.'}}
    },
    verify: () => ({answer: observation('passed', 'Started the prepared candidate with abc and read abc.')}),
    evaluate: ['accepted'],
  }, {calls: 21, handoff: true})
  root = await run.sample()
  await run.ask(goal)
  const conversation = (await run.machine.details(run.conversation))
  const call = conversation.calls.find(item => item.target?.definition.name === 'develop')!
  assert.equal(call.outcome!.status, 'failed')
  const checkpoint = call.outcome!.content as {reason: string; position: string; input: {goal: string; candidate: Json}}
  assert.equal(checkpoint.reason, 'Call allowance exhausted before inference')
  assert.equal(run.installs().length, 0, 'Nothing was installed at the checkpoint')
  // The conversation handed the checkpoint over by the call's ID; the code read it exactly.
  const handoff = conversation.calls.find(item => item.target?.definition.name === 'handoff')!
  const {at} = await run.machine.value(handoff.args!) as {at: number}
  assert.equal(handoff.outcome!.status, 'completed', JSON.stringify(handoff.outcome))
  const handed = handoff.outcome!.content as {key: string; schedule: {id: string; configuration: Record<string, Json>}; checkpoint: {position: string; input: Json}}
  assert.equal(handed.key, 'development:sample')
  assert.deepEqual(handed.checkpoint, {position: 'verify', input: checkpoint.input})
  assert.deepEqual({name: handed.schedule.configuration.name, entry: handed.schedule.configuration.entry, input: handed.schedule.configuration.input, start: handed.schedule.configuration.start},
    {name: 'development:sample', entry: 'continue_development', input: {key: 'development:sample'}, start: at})
  const record = await run.machine.state!.get('user', handed.key)
  assert.deepEqual(record.value, {goal, status: 'checkpoint', checkpoint: {position: 'verify', input: checkpoint.input}, history: [{at, event: 'handoff', call: call.id}]})
  // The schedule exists and is paused here so that the test drives the one occurrence itself.
  const signal = new AbortController().signal
  const schedules = await run.schedules.read(signal) as {items: {id: string; status: string; configuration: {name: string}}[]}
  const schedule = schedules.items.find(item => item.configuration.name === handed.key)!
  assert.equal(schedule.status, 'active')
  await run.schedules.send({action: 'pause', id: schedule.id}, signal)
  // One occurrence, as the schedule would run it: it continues at verify, delivers, and records the result.
  const preparation = run.builder.preparation!
  const occurrence = await run.machine.invoke(preparation, 'continue_development', {key: handed.key}, {calls: 64, steps: 192, concurrency: 2, deadline: Date.now() + 120000})
  const outcome = await run.machine.run(occurrence)
  assert.deepEqual(outcome, {status: 'completed', content: {status: 'delivered', detail: 'The chain completed; the result is in the work record.'}})
  const delivered = await run.machine.state!.get('user', handed.key)
  const value = delivered.value as {status: string; result: {agents: string[]}; history: unknown[]}
  assert.equal(value.status, 'delivered')
  assert.deepEqual(value.result.agents, ['delivered-sample'])
  assert.deepEqual(value.history.at(-1), {event: 'completed', position: 'verify'})
  assert.equal(run.installs().length, 1, 'The scheduled occurrence delivered the retained candidate')
  const continued = run.machine.inspect(occurrence).calls.filter(item => item.target?.definition.name === 'verify')
  assert.equal(continued.length, 1)
  assert.deepEqual(await run.machine.value(continued[0]!.args!), checkpoint.input)
  assert.equal(run.machine.inspect(continued[0]!.childId!).limits.calls, 64, 'The position runs under its own allowance, clamped to the occurrence')
  // A second occurrence finds the delivered record and does nothing.
  const idle = await run.machine.run(await run.machine.invoke(preparation, 'continue_development', {key: handed.key}, {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 60000}))
  assert.deepEqual(idle, {status: 'completed', content: {status: 'idle', detail: 'The work record is delivered; nothing to continue.'}})
})

test('a repair round that reports a new build of a served root has its service replaced before observation', async t => {
  let first = '', second = '', served = '', observed = ''
  const run = await builderMachine(t, {
    develop: (round, _text, request) => {
      const results = modelCalls(request.messages).messages.filter((message: any) => message.role === 'tool')
      if (round === 1 && !results.length) return {call: 'machine.service.serve', args: {name: 'Sample site', root: first, index: 'file:///index.html', scope: 'instance'}}
      if (round === 1) {served = JSON.parse(results[0].content).id; return {answer: {...candidate({id: 'sample', version: 0, root: first}) as object, services: [served]}}}
      // The builder rebuilt and prepared the site again, but did not replace its service.
      return {answer: {...candidate({id: 'sample', version: 0, root: second}) as object, services: [served]}}
    },
    verify: (round, text) => {
      if (round === 2) observed = text
      return {answer: round === 1 ? observation('failed', 'The heading reads Old.') : observation('passed', 'The heading reads New.')}
    },
    evaluate: ['revise', 'accepted'],
  })
  const site = async (heading: string) => {
    const source = join(run.directory, 'site-' + heading)
    mkdirSync(source, {recursive: true})
    writeFileSync(join(source, 'package.yaml'), 'kind: agent\nname: test/delivered-sample\nversion: "1"\ntitle: Delivered sample\ndescription: Show the sample site.\nentry: delivered_sample\n'
      + 'resources:\n  - uri: file:///index.html\n    mimeType: text/html\n    path: index.html\n')
    writeFileSync(join(source, 'delivered_sample.md'), '---\nname: delivered_sample\ndescription: Return the supplied text.\nlanguage: javascript\ninput:\n  type: string\n---\nexport default function(input) { return input }\n')
    writeFileSync(join(source, 'index.html'), `<!doctype html><title>Sample</title><h1>${heading}</h1>`)
    return run.machine.prepare(await buildFile(join(source, 'package.yaml')), [])
  }
  first = await site('Old'); second = await site('New')
  const outcome = await run.ask(goal)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const replacements = run.machine.executions.flatMap(execution => run.machine.inspect(execution.id).calls)
    .filter(call => call.target?.definition.name === 'machine.service.replace')
  assert.equal(replacements.length, 1, 'The service running the superseded root was replaced once')
  const replaced = await run.machine.value(replacements[0]!.args!) as {id: string; configuration: {root: string}}
  assert.deepEqual([replaced.id, replaced.configuration.root], [served, second])
  const current = (await run.machine.outcome(replacements[0]!.outcome!)).content as {id: string}
  assert.ok(current.id && current.id !== served, 'The replacement runs as a new service')
  assert.ok(observed.includes(current.id) && !observed.includes(served), 'The observer receives the service that runs the new build')
})
