import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {basename, join} from 'node:path'
import {parseSource} from '../native/parse.ts'
import {builderSource, runDevelopment, simplePlan, simpleCandidate, retained} from './fixtures/agent-builder.ts'

test('Agent Builder separates planning, implementation, observation and acceptance through its own native control flow', async t => {
  const run = await runDevelopment(t)
  assert.equal(run.outcome.status, 'completed', JSON.stringify(run.outcome))
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(run.result.report.phase, 'verified')
  assert.deepEqual(run.calls.filter(call => ['plan_development', 'implement_change', 'observe_requirement', 'review_requirement'].includes(call.name))
    .map(call => [call.name, call.input.phase ?? null]), [
      ['plan_development', null], ['review_requirement', 'plan'], ['implement_change', null],
      ['review_requirement', 'source'], ['observe_requirement', 'behavior'], ['review_requirement', 'behavior'],
    ])
  assert.ok(run.result.rounds > 1, 'A stage must not perform the complete product development loop')
  assert.ok(run.control.executions.some(item => item.target.definition.name === 'verify_requirement'))
})

test('a missing observation repeats verification without repeating implementation', async t => {
  let reviews = 0
  const run = await runDevelopment(t, {review_requirement: input => ({
    decision: input.phase === 'behavior' && ++reviews === 1 ? 'observe' : 'accepted',
  })})
  assert.equal(run.result.transition, 'complete')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'observe_requirement').length, 2)
  assert.ok(run.calls.filter(call => call.name === 'observe_requirement')[1]!.input.previousObservation)
})

test('replacing a service invalidates behavior but keeps acceptance of unchanged source', async t => {
  let changes = 0, runtimeReviews = 0
  const run = await runDevelopment(t, {
    implement_change: () => ({...simpleCandidate(), services: ['service:' + ++changes]}),
    inspect_services: () => ({items: [{id: 'service:' + changes, desired: 'running', status: 'running'}]}),
    review_requirement: input => ({decision: input.phase === 'behavior' && ++runtimeReviews === 1 ? 'revise' : 'accepted'}),
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(changes, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source').length, 1)
  assert.deepEqual(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'behavior')
    .map(call => call.input.services), [['service:1'], ['service:2']])
})

test('an unchanged rejected source returns to planning once instead of repeating reviews and service restarts', async t => {
  let changes = 0, plans = 0
  const run = await runDevelopment(t, {
    plan_development: () => {plans++; return simplePlan()},
    implement_change: () => ({...simpleCandidate(), services: ['service:' + ++changes]}),
    inspect_services: () => ({items: [{id: 'service:' + changes, desired: 'running', status: 'running'}]}),
    review_requirement: input => {
      if (input.phase === 'source') assert.equal(input.change.id, 'create')
      return {decision: input.phase === 'source' ? 'revise' : 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'blocked', JSON.stringify(run.result))
  assert.equal(changes, 2)
  assert.equal(plans, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source').length, 1)
  assert.match(run.result.problems.join(' '), /rejected source subject remains unchanged/)
})

test('rewriting a report cannot repeat a capacity-refused subject and exact observed call set', async t => {
  const exact = {id: 'original-observation', name: 'operation', status: 'completed', args: {},
    outcome: {status: 'completed', content: 'Complete evidence'}}
  let reports = 0
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'Report wording ' + ++reports, tests: [], limitations: []}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : {executionId: input.target, calls: [exact], more: false},
    review_requirement: input => input.phase === 'behavior'
      ? {isError: true, content: {error: {type: 'context_length_exceeded'}}} : {decision: 'accepted'},
  })
  assert.equal(run.result.transition, 'blocked', JSON.stringify(run.result))
  assert.equal(reports, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'behavior').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('a concrete defect returns only the responsible change to implementation', async t => {
  let reviews = 0, writes = 0
  const summary = 'Current sources: revisions/second/worker.md; retained data: data/records.json. Do not use revisions/first.'
  const run = await runDevelopment(t, {
    implement_change: () => ({...simpleCandidate('prepared:' + ++writes), summary}),
    review_requirement: input => ({decision: input.phase === 'source' && ++reviews === 1 ? 'revise' : 'accepted'}),
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(writes, 2)
  const second = run.calls.filter(call => call.name === 'implement_change')[1]!.input
  assert.equal(second.change.id, 'create')
  assert.equal(second.feedback[0].requirement.id, 'source')
  assert.equal(second.implementation.summary, summary)
  const previous = run.calls.filter(call => call.name === 'implement_change')[0]!
  const retainedCall = run.control.view(run.execution).calls.find(call => call.id === second.implementation.receipt.callId)!
  assert.equal(retainedCall.target!.definition.name, 'implement_change')
  assert.equal((retainedCall.outcome!.content as any).summary, summary)
  assert.equal(previous.input.implementation, null)
  assert.equal(run.calls.filter(call => call.name === 'observe_requirement').length, 1)
})

test('unavailable review retains the candidate and never regenerates successful work', async t => {
  const run = await runDevelopment(t, {review_requirement: input => input.phase === 'source'
    ? {isError: true, content: {error: 'Exact review input exceeds model capacity'}} : {decision: 'accepted'}})
  assert.equal(run.outcome.status, 'completed')
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.result.report.artifacts[0].root, 'prepared:one')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'observe_requirement').length, 0)
  assert.match(run.result.problems.join(' '), /capacity/)
})

test('a failed stage retains its admission and completed effects even without a candidate report', async t => {
  let writes = 0
  const failure = {error: {type: 'api_error', message: 'Provider silence allowance exhausted'}}
  const run = await runDevelopment(t, {implement_change: input => input.action === 'write'
    ? {path: 'agent/main.md', version: 'retained:' + ++writes}
    : {isError: true, content: failure}}, 'Create an uppercase worker.',
    `export default async (input, tools) => {
      await tools.implementation_effect({action: 'write'})
      return tools.implementation_effect({action: 'generate'})
    }`)
  assert.equal(run.outcome.status, 'completed', JSON.stringify(run.outcome))
  assert.equal(run.result.transition, 'blocked')
  assert.deepEqual(run.result.report.artifacts, [], 'No candidate was returned before failure')
  const retained = run.result.report.stageFailure
  assert.equal(retained.name, 'implement_change')
  assert.equal(retained.outcome.status, 'failed')
  assert.equal(retained.receipt.executionId, retained.observation.executionId)
  assert.deepEqual(retained.observation.calls.map((call: any) => call.status), ['completed', 'failed'])
  const calls = run.control.view(retained.receipt.executionId).calls
  assert.deepEqual(calls[0]!.outcome!.content, {path: 'agent/main.md', version: 'retained:1'})
  assert.deepEqual(calls[1]!.outcome!.content, failure)
  assert.equal(writes, 1, 'Observation must not rerun the failed stage or its prior effects')
  assert.deepEqual(run.result.carry.stageFailure, retained)
})

test('a stale test cannot certify the current candidate or trigger automatic rebuilding', async t => {
  let attempts = 0
  const run = await runDevelopment(t, {observe_requirement: input => ({
    summary: 'Observed test.', tests: ['run:' + (++attempts === 1 ? 'prepared:old' : input.artifacts[0].root)], limitations: [],
  })})
  assert.equal(run.result.transition, 'complete')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(attempts, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'behavior').length, 1)
})

test('later changes invalidate prior evidence but do not repeat accepted implementations', async t => {
  const plan = simplePlan()
  plan.requirements.push({id: 'preservation', kind: 'behavior', description: 'Preserve uppercase.', procedure: 'Invoke again.', components: ['worker']})
  plan.changes.push({id: 'revision', description: 'Revise metadata.', components: ['worker'], requirements: ['preservation'], dependsOn: ['create']})
  let writes = 0
  const run = await runDevelopment(t, {plan_development: () => plan, implement_change: () => simpleCandidate('prepared:' + ++writes)})
  assert.equal(run.result.transition, 'complete')
  assert.equal(writes, 2)
  const sourceChecks = run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source')
  assert.equal(sourceChecks.length, 2)
  assert.deepEqual(sourceChecks.map(call => call.input.artifacts[0].root), ['prepared:1', 'prepared:2'])
})

test('scoped review retains full declared sources and independently checks integration', async t => {
  const plan = {
    components: [{id: 'left', contract: 'Produce input.', dependsOn: []}, {id: 'right', contract: 'Consume input.', dependsOn: ['left']}],
    requirements: [
      {id: 'left', kind: 'source', description: 'Producer correctness.', procedure: 'Inspect producer.', components: ['left']},
      {id: 'right', kind: 'source', description: 'Consumer correctness.', procedure: 'Inspect consumer.', components: ['right']},
      {id: 'together', kind: 'integration', description: 'End-to-end contract.', procedure: 'Invoke producer and consumer.', components: ['left', 'right']},
    ],
    changes: [{id: 'path', description: 'Minimal complete path.', components: ['left', 'right'], requirements: ['left', 'right', 'together'], dependsOn: []}],
  }
  const large = 'Complete retained source. '.repeat(2000)
  const run = await runDevelopment(t, {
    plan_development: () => plan,
    implement_change: () => ({...simpleCandidate(), artifacts: ['left', 'right'].map(component => ({
      component, root: 'prepared:pair', sources: [component], resources: [],
    }))}),
    inspect_agent: input => input.target.startsWith('prepared:') ? {...retained(input.target),
      sources: ['left', 'right'].map(name => ({definition: {name}, language: 'javascript', code: large + name}))}
      : input.target.startsWith('run:') ? {root: 'prepared:pair', executionId: input.target, calls: [], more: false, outcome: {status: 'completed', content: 'Observed complete path'}}
      : {executionId: input.target, calls: [], more: false},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  const checks = run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source')
  assert.equal(checks.length, 2)
  for (const call of checks) {
    assert.equal(call.input.material.length, 1)
    assert.equal(call.input.material[0].sources[0].code, large + call.input.requirement.id)
  }
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'integration').length, 1)
  const integration = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'integration')!.input
  assert.equal(integration.material.length, 1, 'One prepared contract is shared by both component scopes')
  assert.equal(integration.material[0].root, 'prepared:pair')
  assert.deepEqual(integration.material[0].composition, retained('prepared:pair').composition)
  assert.deepEqual(integration.components, plan.components, 'All contracts and dependencies remain exact')
  assert.deepEqual(integration.artifacts.map((item: any) => item.component), ['left', 'right'])
})

test('a visual requirement cannot pass on DOM and a worker claim without a screenshot', async t => {
  const plan = simplePlan()
  plan.requirements.push({id: 'visual', kind: 'visual', description: 'Visible interface.', procedure: 'Inspect actual pixels.', components: ['worker']})
  plan.changes[0]!.requirements.push('visual')
  const run = await runDevelopment(t, {plan_development: () => plan,
    review_requirement: input => ({decision: input.observation?.observerReport?.limitations.length ? 'blocked' : 'accepted'}),
    observe_requirement: input => ({
    summary: 'No visual evidence.', tests: ['run:' + input.artifacts[0].root],
    limitations: input.feedback?.length ? ['Native screenshot unavailable.'] : [],
  })})
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.result.report.requirements.find((item: any) => item.id === 'visual').status, 'pending')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('undeclared retained sources cannot disappear from the review scope', async t => {
  let attempts = 0
  const run = await runDevelopment(t, {
    implement_change: () => ++attempts === 1 ? simpleCandidate() : {isError: true, content: 'Missing component ownership cannot be resolved'},
    inspect_agent: input => ({...retained(input.target),
    sources: [...retained().sources, {definition: {name: 'hidden'}, code: 'Unreviewed authored behavior', language: 'javascript'}]})})
  assert.equal(run.result.transition, 'blocked')
  assert.ok(!run.calls.some(call => call.name === 'review_requirement' && call.input.phase === 'source'))
})

test('a failed independent observation retains candidates and prevents acceptance', async t => {
  const run = await runDevelopment(t, {observe_requirement: () => ({isError: true, content: 'Browser unavailable'})})
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.result.report.artifacts[0].root, 'prepared:one')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.match(run.result.problems.join(' '), /Browser unavailable/)
})

test('Agent Builder source basenames match local name segments and reviewer has no mutation tools', () => {
  const visit = (path: string) => {
    for (const entry of readdirSync(path, {withFileTypes: true})) {
      const file = join(path, entry.name)
      if (entry.isDirectory()) visit(file)
      else if (file.endsWith('.md')) {
        const name = parseSource(readFileSync(file, 'utf8'), []).definition.name
        assert.equal(basename(file, '.md'), name.split('.').at(-1), file)
      }
    }
  }
  visit('bundles/agent-builder')
  const reviewer = builderSource('review_requirement')
  assert.ok('model' in reviewer)
  assert.equal(reviewer.model.select?.operation, 'classification')
  assert.deepEqual(reviewer.tools, [])
  const verifier = builderSource('verify_requirement')
  assert.ok('model' in verifier)
  assert.ok(!verifier.tools.includes('write_file') && !verifier.tools.includes('build_agent'))
})

test('complete paginated observations reach the reviewer without trimming or serializing nested JSON', async t => {
  const first = 'Exact evidence. '.repeat(2000), last = 'Final observed value'
  const run = await runDevelopment(t, {inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
    : input.target.startsWith('run:') ? {root: 'prepared:one', executionId: input.target,
      calls: [{name: 'operation', content: input.after ? last : first}], more: !input.after, cursor: input.after ? 2 : 1,
      outcome: {status: 'completed', content: 'HELLO'}}
    : {executionId: input.target, calls: [], more: false}})
  assert.equal(run.result.transition, 'complete')
  const evidence = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'behavior')!.input.observation
  assert.deepEqual(evidence.tests[0].calls.map((call: any) => call.content), [first, last])
  assert.equal(typeof evidence.tests[0], 'object')
})

test('a stalled inspection cursor cannot certify a test or spin inside pagination', async t => {
  let observations = 0
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'Inspect retained evidence.', tests: ['run:prepared:one'],
      limitations: ++observations > 1 ? ['Inspection cannot advance.'] : []}),
    review_requirement: input => ({decision: input.observation?.observerReport?.limitations.length ? 'blocked' : 'accepted'}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : input.target.startsWith('run:') ? {root: 'prepared:one', executionId: input.target, calls: [], more: true, cursor: 0}
      : {executionId: input.target, calls: [], more: false},
  })
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.match(run.calls.filter(call => call.name === 'observe_requirement')[1]!.input.feedback.join(' '), /cursor did not advance/)
  assert.equal(run.result.report.requirements.find((item: any) => item.id === 'behavior').status, 'pending')
})

test('an older healthy service cannot certify a new candidate at the same address', async t => {
  let proposals = 0
  const run = await runDevelopment(t, {
    implement_change: () => ({...simpleCandidate(), services: [++proposals === 1 ? 'old-service' : 'current-service']}),
    inspect_services: () => ({items: ['old', 'current'].map(version => ({id: version + '-service', status: 'running', desired: 'running',
      observation: {url: 'http://localhost:8123'}, configuration: {recipient: {root: {$ref: version === 'old' ? 'prepared:old' : 'prepared:one'}}}}))}),
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(proposals, 2)
  assert.match(run.calls.filter(call => call.name === 'implement_change')[1]!.input.feedback[0], /another revision/)
  assert.deepEqual(run.result.report.services, ['current-service'])
})

test('instruction libraries need source acceptance without a fabricated callable test', async t => {
  const plan = simplePlan()
  plan.requirements = plan.requirements.filter(item => item.kind === 'source')
  plan.changes[0]!.requirements = ['source']
  const run = await runDevelopment(t, {plan_development: () => plan, inspect_agent: input => ({root: input.target, available: true,
    composition: {entry: null}, sources: [{definition: {name: 'worker'}, instructions: 'Reusable guidance.'}], resources: []})})
  assert.equal(run.result.transition, 'complete')
  assert.ok(!run.calls.some(call => call.name === 'observe_requirement'))
})

test('specific classifier feedback reaches the owning change without an explanation generator', async t => {
  let reviewed = false
  const run = await runDevelopment(t, {implement_change: () => simpleCandidate(reviewed ? 'prepared:corrected' : 'prepared:one'), review_requirement: input => {
    if (input.phase === 'source' && !reviewed) {
      reviewed = true
      return {decision: 'revise', reason: 'contract_mismatch'}
    }
    return {decision: 'accepted', reason: 'requirement_met'}
  }})
  assert.equal(run.result.transition, 'complete')
  const correction = run.calls.filter(call => call.name === 'implement_change')[1]!.input
  assert.equal(correction.feedback[0].assessment.reason, 'contract_mismatch')
})

test('invalid plan feedback is retained before the next planning decision', async t => {
  let planned = false
  const run = await runDevelopment(t, {plan_development: input => {
    const plan = simplePlan()
    if (!planned) {planned = true; plan.components[0]!.dependsOn = ['missing']}
    else {
      assert.match(input.feedback[0].problems.join(' '), /dependency/)
      assert.deepEqual(input.feedback[0].plan.components[0].dependsOn, ['missing'])
    }
    return plan
  }})
  assert.equal(run.result.transition, 'complete')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('planning rejects discovery-only stages and future component dependencies before implementation', async t => {
  let plans = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      const plan = simplePlan()
      if (++plans > 1) {
        assert.match(input.feedback[0].problems.join(' '), /preliminary discovery|Preliminary discovery/)
        assert.match(input.feedback[0].problems.join(' '), /cannot precede its component dependencies/)
        assert.equal(input.feedback[0].plan.changes[0].id, 'inspect')
        return plan
      }
      plan.components.push({id: 'assembly', contract: 'Assemble the worker.', dependsOn: ['worker']})
      plan.requirements.push({id: 'assembly-source', kind: 'source', components: ['assembly'],
        description: 'Assembly identity.', procedure: 'Read the retained descriptor.'},
      {id: 'integration', kind: 'integration', components: ['worker', 'assembly'],
        description: 'Connected work.', procedure: 'Invoke the assembly.'})
      plan.changes.unshift({id: 'inspect', description: 'Only inspect the empty workspace.', components: [], requirements: [], dependsOn: []},
        {id: 'empty-assembly', description: 'Report an assembly before its worker exists.', components: ['assembly'], requirements: ['assembly-source'], dependsOn: []})
      plan.changes.at(-1)!.requirements.push('integration')
      return plan
    },
    implement_change: input => {
      assert.equal(plans, 2)
      assert.deepEqual(input.feedback, [], 'An accepted corrected plan must not forward stale validation failures')
      return simpleCandidate()
    },
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('an implementation can return an impossible stage to planning without fabricating a candidate', async t => {
  let implementations = 0, plans = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      if (++plans > 1) {
        assert.equal(input.feedback[0].proposal.decision, 'replan')
        assert.match(input.feedback[0].proposal.summary, /forbids/)
        assert.ok(input.feedback[0].receipt.callId)
      }
      return simplePlan()
    },
    implement_change: () => ++implementations === 1
      ? {decision: 'replan', summary: 'The proposed procedure forbids authoring the required worker.', artifacts: [], services: [], selections: []}
      : simpleCandidate(),
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(plans, 2)
  assert.equal(implementations, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source').length, 1)
})

test('an unavailable implementation capability stops with its exact candidate retained', async t => {
  const run = await runDevelopment(t, {implement_change: () => ({...simpleCandidate(), decision: 'blocked',
    summary: 'The required external resource is not granted; the authored worker is retained.'})})
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.result.report.artifacts[0].root, 'prepared:one')
  assert.match(run.result.problems.join(' '), /not granted/)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.ok(!run.calls.some(call => call.name === 'review_requirement' && call.input.phase === 'source'))
})

test('an unchanged invalid candidate report returns to planning instead of repeating discovery indefinitely', async t => {
  let implementations = 0, plans = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      if (++plans > 1) {
        assert.equal(implementations, 2)
        assert.match(input.feedback[0].problems.join(' '), /omitted a component/)
        assert.deepEqual(input.proposal.artifacts, [])
      }
      return simplePlan()
    },
    implement_change: () => ++implementations < 3 ? {decision: 'ready', summary: 'No candidate exists. Observation ' + implementations,
      artifacts: [], services: [], selections: []} : simpleCandidate(),
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(plans, 2)
  assert.equal(implementations, 3)
})

test('missing source scope is replanned with complete material instead of ending as a pending observation', async t => {
  let plans = 0, sourceReviews = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      if (++plans > 1) {
        assert.equal(input.feedback[0].assessment.decision, 'observe')
        assert.equal(input.feedback[0].material[0].sources[0].code, retained().sources[0]!.code)
      }
      const plan = simplePlan()
      if (plans > 1) plan.requirements[0]!.procedure = 'Inspect the full source and its public input contract.'
      return plan
    },
    review_requirement: input => ({decision: input.phase === 'source' && ++sourceReviews === 1 ? 'observe' : 'accepted'}),
  })
  assert.equal(run.result.transition, 'complete')
  assert.equal(plans, 2)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('unchanged insufficient source scope cannot spin through repeated reviews after replanning', async t => {
  const run = await runDevelopment(t, {review_requirement: input => ({decision: input.phase === 'source' ? 'observe' : 'accepted'})})
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'plan_development').length, 2)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source').length, 1)
  assert.match(run.result.problems.join(' '), /scope remains unchanged/)
})

test('new dependency acceptance allows a previously incomplete assembly review without rebuilding', async t => {
  let plans = 0, assemblyReviews = 0
  const run = await runDevelopment(t, {
    plan_development: () => {
      const plan = simplePlan()
      plan.components.push({id: 'assembly', contract: 'Assemble the worker.', dependsOn: ['worker']})
      plan.requirements.push({id: 'assembly', kind: 'source', description: 'The entry references the accepted worker.',
        procedure: 'Compare the retained descriptor and earlier source acceptance.', components: ['assembly']})
      plan.requirements[1]!.kind = 'integration'
      plan.changes[0]!.components.push('assembly')
      if (++plans === 1) plan.requirements.unshift(plan.requirements.pop()!)
      plan.changes[0]!.requirements = plan.requirements.map(item => item.id)
      return plan
    },
    implement_change: () => ({...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
      {component: 'assembly', root: 'prepared:one', sources: [], resources: []}]}),
    review_requirement: input => {
      if (input.requirement?.id === 'assembly') {
        assemblyReviews++
        return {decision: input.acceptance.some((item: any) => item.id === 'source') ? 'accepted' : 'observe'}
      }
      return {decision: 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(assemblyReviews, 2)
  assert.equal(plans, 2)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('a changed dependency invalidates a dependent review even when its own prepared artifact stays unchanged', async t => {
  const plan = simplePlan()
  plan.components.push({id: 'assembly', contract: 'Assemble the worker.', dependsOn: ['worker']})
  plan.requirements.push({id: 'assembly-source', kind: 'source', description: 'The assembly references the worker.',
    procedure: 'Inspect the descriptor and exact dependency.', components: ['assembly']})
  plan.requirements[1]!.kind = 'integration'
  plan.requirements[1]!.components.push('assembly')
  plan.changes[0]!.components.push('assembly')
  plan.changes[0]!.requirements.push('assembly-source')
  plan.requirements.push({id: 'new-worker', kind: 'source', description: 'The new worker is correct.', procedure: 'Inspect its full source.', components: ['worker']})
  plan.changes.push({id: 'revise', description: 'Change the worker.', components: ['worker'], requirements: ['new-worker'], dependsOn: ['create']})
  let implementations = 0
  const run = await runDevelopment(t, {
    plan_development: () => plan,
    implement_change: () => {
      const result = simpleCandidate('prepared:' + ++implementations)
      result.artifacts.push({component: 'assembly', root: 'prepared:assembly', sources: [], resources: []})
      return result
    },
    inspect_agent: input => input.target === 'prepared:assembly' ? {...retained(input.target), sources: []}
      : input.target.startsWith('prepared:') ? retained(input.target)
      : input.target.startsWith('run:') ? {root: input.target.slice(4), executionId: input.target, calls: [], outcome: {status: 'completed', content: 'HELLO'}}
      : {executionId: input.target, calls: [], more: false},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  const checks = run.calls.filter(call => call.name === 'review_requirement' && call.input.requirement?.id === 'assembly-source')
  assert.equal(checks.length, 2)
  assert.deepEqual(checks.map(call => call.input.material[0].dependencies[0].root), ['prepared:1', 'prepared:2'])
  assert.ok(checks.every(call => call.input.material[0].composition.entry === 'worker'))
  assert.ok(checks.every(call => call.input.acceptance.some((item: any) => item.id === 'source')))
  assert.equal(implementations, 2)
})

test('a prose test identity requests report correction while preserving the completed observation', async t => {
  let observations = 0
  const receipt = {id: 'original-start', name: 'start_agent', status: 'completed',
    args: {root: 'prepared:one', entry: 'worker', input: 'hello'},
    outcome: {status: 'completed', content: {executionId: 'run:prepared:one'}}}
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'Observed HELLO.', tests: [++observations === 1 ? 'Execution returned HELLO' : 'run:prepared:one'], limitations: []}),
    inspect_agent: input => input.target === 'Execution returned HELLO' ? {isError: true, content: 'Unknown execution'}
      : input.target.startsWith('prepared:') ? retained(input.target)
      : input.target.startsWith('run:') ? {root: 'prepared:one', executionId: input.target, calls: [], more: false, outcome: {status: 'completed', content: 'HELLO'}}
      : {executionId: input.target, calls: [receipt], more: false},
  })
  assert.equal(run.result.transition, 'complete')
  const correction = run.calls.filter(call => call.name === 'observe_requirement')[1]!.input
  assert.equal(correction.previousObservation.observerReport.summary, 'Observed HELLO.')
  assert.deepEqual(correction.previousObservation.calls, [receipt], 'Invalid report text cannot discard the original execution receipt')
  assert.match(correction.feedback.join(' '), /exact executionId/)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('ordinary observer caveats are reviewed semantically instead of automatically blocking completed checks', async t => {
  const run = await runDevelopment(t, {observe_requirement: () => ({summary: 'Every specified input passed.',
    tests: ['run:prepared:one'], limitations: ['Finite testing does not prove all possible inputs.']})})
  assert.equal(run.result.transition, 'complete')
  const review = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'behavior')!
  assert.deepEqual(review.input.observation.observerReport.limitations, ['Finite testing does not prove all possible inputs.'])
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('an observed admission refusal is evidence even though no artifact execution was started', async t => {
  const rejection = {name: 'start_agent', status: 'failed', args: {root: 'prepared:one', entry: 'worker', input: 42},
    outcome: {status: 'failed', content: {error: 'Input of worker: $: expected string'}}}
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'The invalid numeric argument was rejected before work started.', tests: [], limitations: []}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : {executionId: input.target, calls: [rejection], more: false},
  })
  assert.equal(run.result.transition, 'complete')
  const review = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'behavior')!
  assert.deepEqual(review.input.observation.calls, [rejection])
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('inspection can verify an identity without inventing a test invocation', async t => {
  const observation = {name: 'inspect_agent', status: 'completed', args: {target: 'prepared:one'},
    outcome: {status: 'completed', content: retained()}}
  const plan = simplePlan()
  plan.requirements.push({id: 'delivery', kind: 'integration', description: 'Select the verified prepared identity.',
    procedure: 'Inspect the entry and compare the proposed selection.', components: ['worker']})
  plan.changes[0]!.requirements.push('delivery')
  const run = await runDevelopment(t, {
    plan_development: () => plan,
    observe_requirement: input => ({summary: 'Observed the exact current candidate.',
      tests: input.requirement.id === 'delivery' ? [] : ['run:prepared:one'], limitations: []}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : input.target.startsWith('run:') ? {root: 'prepared:one', executionId: input.target,
        calls: [], more: false, outcome: {status: 'completed', content: 'HELLO'}}
      : {executionId: input.target, calls: [observation], more: false},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(run.calls.filter(call => call.name === 'observe_requirement').length, 2)
  const review = run.calls.find(call => call.name === 'review_requirement' && call.input.requirement?.id === 'delivery')!
  assert.deepEqual(review.input.observation.calls, [observation])
  assert.deepEqual(review.input.observation.tests, [])
})

test('a contradictory derived obligation replans without rebuilding the retained working candidate', async t => {
  let plans = 0, reviews = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      const plan = simplePlan()
      if (++plans === 1) plan.requirements[1]!.procedure = 'Observe an internal exception after the public schema already rejected input.'
      else {
        assert.equal(Object.hasOwn(input, 'goal'), false, 'The stage selects the original goal from its caller')
        assert.equal(input.artifacts[0].root, 'prepared:one')
        assert.equal(input.feedback[0].assessment.reason, 'invalid_obligation')
      }
      return plan
    },
    review_requirement: input => input.phase === 'behavior' && ++reviews === 1
      ? {decision: 'replan', reason: 'invalid_obligation'} : {decision: 'accepted'},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(plans, 2)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source').length, 1,
    'An unchanged exact source obligation keeps its earlier acceptance')
})

test('delivery review receives the prior accepted obligations on the exact current candidate', async t => {
  const plan = simplePlan()
  plan.requirements.push({id: 'delivery', kind: 'source', description: 'Select the verified revision.',
    procedure: 'Check that source and behavior accepted this exact prepared root.', components: ['worker']})
  plan.changes[0]!.requirements.push('delivery')
  const run = await runDevelopment(t, {plan_development: () => plan, review_requirement: input => {
    if (input.requirement?.id === 'delivery') {
      assert.deepEqual(input.acceptance.map((item: any) => item.id), ['source', 'behavior'])
      for (const item of input.acceptance) {
        assert.ok(item.receipt.callId)
        assert.deepEqual(item.subject.components, ['worker'])
        assert.deepEqual(item.subject.requirement, plan.requirements.find(requirement => requirement.id === item.id))
        assert.equal(input.artifacts.find((artifact: any) => item.subject.components.includes(artifact.component)).root, 'prepared:one')
        assert.equal(Object.hasOwn(item.subject, 'artifacts'), false, 'Exact shared identities are presented once')
      }
    }
    return {decision: 'accepted'}
  }})
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'observe_requirement').length, 1)
})

test('capacity refusal replans complete source obligations without rebuilding the retained candidate', async t => {
  let plans = 0
  const source = 'Complete module. '.repeat(2000)
  const run = await runDevelopment(t, {
    plan_development: input => {
      const plan = simplePlan()
      plan.components.push({id: 'second', contract: 'Second complete module.', dependsOn: []})
      if (++plans === 1) plan.requirements[0]!.components.push('second')
      else {
        assert.equal(input.feedback[0].reason, 'review_capacity')
        assert.equal(input.artifacts.length, 2)
        plan.requirements.push({id: 'source-second', kind: 'source', description: 'Second module source.', procedure: 'Review its complete source.', components: ['second']})
        plan.changes[0]!.requirements.push('source-second')
      }
      plan.changes[0]!.components.push('second')
      return plan
    },
    implement_change: () => ({...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
      {component: 'second', root: 'prepared:one', sources: ['second'], resources: []}]}),
    inspect_agent: input => input.target.startsWith('prepared:') ? {...retained(input.target),
      sources: [retained().sources[0], {definition: {name: 'second'}, instructions: source}]}
      : input.target.startsWith('run:') ? {executionId: input.target, root: 'prepared:one', outcome: {status: 'completed', content: 'HELLO'}, calls: []}
      : {executionId: input.target, calls: []},
    review_requirement: input => {
      if (input.phase === 'source' && input.requirement.components.length > 1) return {isError: true,
        content: {error: {type: 'context_length_exceeded', input_bytes: 69219, max_input_bytes: 64000}}}
      if (input.phase === 'source' && input.requirement.components[0] === 'second') assert.equal(input.material[0].sources[0].instructions, source)
      return {decision: 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(plans, 2)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.result.report.artifacts.length, 2)
})

test('an indivisible oversized review stops without an endless unchanged retry or another implementation', async t => {
  const run = await runDevelopment(t, {review_requirement: input => input.phase === 'source'
    ? {isError: true, content: {error: {type: 'context_length_exceeded', input_bytes: 69219, max_input_bytes: 64000}}}
    : {decision: 'accepted'}})
  assert.equal(run.result.transition, 'blocked')
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.calls.filter(call => call.name === 'plan_development').length, 2)
  assert.equal(run.result.report.artifacts[0].root, 'prepared:one')
})

test('duplicate source ownership is corrected in the report without accepting duplicated scopes', async t => {
  const plan = simplePlan()
  plan.components.push({id: 'assembly', contract: 'The assembled entry.', dependsOn: ['worker']})
  plan.requirements.push({id: 'assembly', kind: 'integration', description: 'Entry is bound.', procedure: 'Inspect identity.', components: ['assembly']},
    {id: 'assembly-source', kind: 'source', description: 'Assembly contract.', procedure: 'Inspect entry contract.', components: ['assembly']})
  plan.changes[0]!.components.push('assembly')
  plan.changes[0]!.requirements.push('assembly-source', 'assembly')
  let reports = 0
  const run = await runDevelopment(t, {
    plan_development: () => plan,
    implement_change: input => {
      if (reports) assert.match(input.feedback[0], /one owning component/)
      return {...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
        {component: 'assembly', root: 'prepared:one', sources: ++reports === 1 ? ['worker'] : [], resources: []}]}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(reports, 2)
})

test('capacity replanning retains exact observations and reuses calls without repeating their effects', async t => {
  let plans = 0, observations = 0, reviews = 0
  const readers = new Map<string, number>()
  const exact = {id: 'recorded-click', name: 'browser_click', status: 'completed', args: {target: 'save'},
    outcome: {status: 'completed', content: 'Saved document: exact original before/after evidence'}}
  const failure = {id: 'recorded-failure', name: 'browser_snapshot', status: 'failed', args: {target: 'old'},
    outcome: {status: 'failed', content: 'Stale reference; captured a fresh complete observation afterward'}}
  const run = await runDevelopment(t, {
    plan_development: input => {
      const plan = simplePlan()
      if (++plans > 1) {
        assert.equal(input.observations[0].report.summary, 'The save already happened.')
        plan.requirements[1]!.description = 'Check the retained save result on the exact document.'
      }
      return plan
    },
    observe_requirement: input => {
      observations++
      if (observations === 1) return {summary: 'The save already happened.', tests: [], limitations: []}
      assert.deepEqual(input.previousObservations[0].calls, [exact, failure])
      return {summary: 'Same complete save evidence; no repeated mutation.', tests: [], evidence: [exact.id], limitations: []}
    },
    inspect_agent: input => {
      if (input.target.startsWith('prepared:')) return retained(input.target)
      if (!readers.has(input.target)) readers.set(input.target, readers.size)
      return {executionId: input.target, calls: readers.get(input.target) === 0 ? [exact, failure] : [], more: false}
    },
    review_requirement: input => {
      if (input.phase === 'behavior') {
        if (++reviews === 1) return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
        assert.deepEqual(input.observation.calls, [exact, failure], 'Reusing success must retain associated failure evidence')
      }
      return {decision: 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(observations, 2)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
  assert.equal(run.result.carry.observations.length, 2)
})

test('a fabricated prior observation cannot become evidence or trigger rebuilding', async t => {
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'Claimed success.', tests: [], evidence: ['outside-observation'], limitations: ['Cannot locate this observation.']}),
    review_requirement: input => ({decision: input.observation?.problems?.length ? 'blocked' : 'accepted'}),
  })
  assert.equal(run.result.transition, 'blocked')
  const check = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'behavior')!
  assert.match(check.input.observation.problems[0], /outside the supplied exact candidate/)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})
