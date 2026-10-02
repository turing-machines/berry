import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runDevelopment, simplePlan, simpleCandidate, retained} from './fixtures/agent-builder.ts'

test('review replanning retains completed later implementations only while their contracts and candidates match', async t => {
  for (const changed of [false, true]) await t.test(changed ? 'changed contract' : 'unchanged contract', async t => {
    let plans = 0, refused = false
    const implementations: string[] = []
    const run = await runDevelopment(t, {
      plan_development: () => {
        const plan = simplePlan()
        plans++
        for (const id of ['second', 'third']) {
          plan.components.push({id, contract: id + (changed && plans > 1 && id === 'second' ? ' revised contract' : ' library'), dependsOn: []})
          plan.requirements.push({id: id + '-source', kind: 'source', description: 'Complete library.',
            procedure: 'Read the complete source.' + (plans > 1 && id === 'second' ? ' Check its retained contract independently.' : ''), components: [id]})
          plan.changes.push({id: id + '-change', description: 'Implement ' + id, components: [id], requirements: [id + '-source'], dependsOn: ['create']})
        }
        return plan
      },
      implement_change: input => {
        implementations.push(input.change.id)
        assert.ok(implementations.length <= 4, 'Review repair cannot repeatedly run a completed implementation')
        if (input.change.id === 'create') return simpleCandidate()
        const id = input.change.components[0]
        return {...simpleCandidate(), artifacts: [...input.artifacts.filter((item: any) => item.component !== id),
          {component: id, root: 'prepared:' + id, sources: [id], resources: []}]}
      },
      inspect_agent: input => input.target === 'prepared:second' || input.target === 'prepared:third'
        ? {...retained(input.target), sources: [{definition: {name: input.target.slice(9)}, instructions: 'Complete library.'}]}
        : input.target.startsWith('prepared:') ? retained(input.target)
        : {executionId: input.target, root: 'prepared:one', calls: [], outcome: {status: 'completed', content: 'HELLO'}},
      review_requirement: input => {
        if (input.requirement?.id === 'second-source' && !refused) {
          refused = true
          return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
        }
        return {decision: 'accepted'}
      },
    })
    assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
    assert.equal(plans, 2)
    assert.deepEqual(implementations, ['create', 'second-change', ...(changed ? ['second-change'] : []), 'third-change'])
  })
})

test('capacity repair resumes an available stage while a later component is still unbuilt', async t => {
  let plans = 0, implementations = 0, refused = false
  const run = await runDevelopment(t, {
    plan_development: () => {
      const plan = simplePlan()
      if (++plans > 1) plan.requirements[1]!.procedure = 'Check the complete retained uppercase outcome.'
      plan.components.push({id: 'later', contract: 'Independent library.', dependsOn: []})
      plan.requirements.push({id: 'later-source', kind: 'source', description: 'Complete library.', procedure: 'Read the library.', components: ['later']})
      plan.changes.push({id: 'later-change', description: 'Add the library.', components: ['later'], requirements: ['later-source'], dependsOn: ['create']})
      return plan
    },
    implement_change: input => {
      implementations++
      if (implementations === 1) return simpleCandidate()
      assert.equal(input.change.id, 'later-change', 'A missing future component cannot send an available earlier stage back to implementation')
      return {...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
        {component: 'later', root: 'prepared:library', sources: ['notes'], resources: []}]}
    },
    inspect_agent: input => input.target === 'prepared:library' ? {...retained(input.target), sources: [{definition: {name: 'notes'}, instructions: 'Whole library.'}]}
      : input.target.startsWith('prepared:') ? retained(input.target)
      : {executionId: input.target, root: 'prepared:one', calls: [], outcome: {status: 'completed', content: 'HELLO'}},
    review_requirement: input => {
      if (input.phase === 'behavior' && !refused) {
        refused = true
        return {isError: true, content: {error: {type: 'context_length_exceeded'}}}
      }
      return {decision: 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(plans, 2)
  assert.equal(implementations, 2, 'Only the initial worker and the later library are implemented')
})

test('an invalid observation citation retains its actual calls for correction without repeating the effect', async t => {
  let observations = 0, first: string | undefined
  const effect = {id: 'actual-write', name: 'write_file', status: 'completed', args: {path: 'record', value: 7},
    outcome: {status: 'completed', content: {version: 'original-version'}}}
  const run = await runDevelopment(t, {
    observe_requirement: input => {
      if (++observations === 1) return {summary: 'Write completed; mistaken evidence identity.', tests: [], evidence: ['wrong-execution-id'], limitations: []}
      assert.deepEqual(input.previousObservations[0].calls, [effect])
      assert.match(input.previousObservations[0].problems[0], /calls\[\]\.id/)
      return {summary: 'Corrected citation of the same completed write.', tests: [], evidence: [effect.id], limitations: []}
    },
    inspect_agent: input => {
      if (input.target.startsWith('prepared:')) return retained(input.target)
      first ??= input.target
      return {executionId: input.target, calls: input.target === first ? [effect] : [], more: false}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(observations, 2)
  assert.equal(run.result.carry.observations.length, 2, 'Both reports retain their observed work')
  const reviews = run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'behavior')
  assert.equal(reviews.length, 1)
  assert.deepEqual(reviews[0]!.input.observation.calls, [effect])
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('a verifier may cite a known call from its own recorded work without duplicating it', async t => {
  const exact = {id: 'current-read', name: 'read_text_file', status: 'completed', args: {path: 'record'},
    outcome: {status: 'completed', content: {text: 'HELLO'}}}
  const run = await runDevelopment(t, {
    observe_requirement: () => ({summary: 'Observed the exact file.', tests: [], evidence: [exact.id], limitations: []}),
    inspect_agent: input => input.target.startsWith('prepared:') ? retained(input.target)
      : {executionId: input.target, calls: [exact], more: false},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  const review = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'behavior')!
  assert.deepEqual(review.input.observation.calls, [exact])
})

test('a lifecycle observation replaces a stopped service identity without repeating implementation', async t => {
  let restarted = false, observations = 0
  const run = await runDevelopment(t, {
    implement_change: () => ({...simpleCandidate(), services: ['service:before']}),
    inspect_services: () => ({items: [{id: restarted ? 'service:after' : 'service:before', status: 'running', desired: 'running',
      configuration: {recipient: {root: {$ref: 'prepared:one'}}}}]}),
    observe_requirement: input => {
      assert.deepEqual(input.services, ['service:before'])
      assert.equal(++observations, 1, 'A completed lifecycle check must not restart its replacement again')
      restarted = true
      return {summary: 'Stopped the original, started its replacement and checked persisted state.', tests: ['run:prepared:one'],
        services: ['service:after'], limitations: []}
    },
    review_requirement: input => {
      if (input.phase === 'behavior') assert.deepEqual(input.services, ['service:after'])
      return {decision: 'accepted'}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.deepEqual(run.result.report.services, ['service:after'])
  assert.deepEqual(run.result.carry.observations[0].subject.services, ['service:after'])
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('an invalid lifecycle replacement retains its report without certifying another prepared revision', async t => {
  let restarted = false
  const run = await runDevelopment(t, {
    implement_change: () => ({...simpleCandidate(), services: ['service:before']}),
    inspect_services: () => ({items: [{id: restarted ? 'service:wrong' : 'service:before', status: 'running', desired: 'running',
      configuration: {recipient: {root: {$ref: restarted ? 'prepared:other' : 'prepared:one'}}}}]}),
    observe_requirement: () => {
      restarted = true
      return {summary: 'Restarted a service.', tests: ['run:prepared:one'], services: ['service:wrong'], limitations: []}
    },
  })
  assert.equal(run.result.transition, 'blocked', JSON.stringify(run.result))
  assert.deepEqual(run.result.carry.observations[0].report.services, ['service:wrong'])
  assert.deepEqual(run.result.report.services, ['service:before'])
  assert.match(run.result.problems[0], /replacement report is invalid/)
  assert.equal(run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'behavior').length, 0)
  assert.equal(run.calls.filter(call => call.name === 'implement_change').length, 1)
})

test('capacity replanning can replace a component with complete module scopes on the same retained root', async t => {
  let plans = 0, reports = 0
  const resources = ['markup', 'style', 'script'].map(uri => ({uri, text: 'Complete ' + uri + ' module.'}))
  const run = await runDevelopment(t, {
    plan_development: input => {
      const split = ++plans > 1
      if (split) {
        assert.equal(input.feedback[0].reason, 'review_capacity')
        assert.equal(input.artifacts[1].component, 'web')
      }
      const plan = simplePlan()
      for (const id of split ? resources.map(item => item.uri) : ['web']) {
        plan.components.push({id, contract: 'Retained ' + id, dependsOn: []})
        plan.requirements.push({id: 'source-' + id, kind: 'source', description: 'Review ' + id,
          procedure: 'Read its complete module.', components: [id]})
        plan.changes[0]!.components.push(id)
        plan.changes[0]!.requirements.push('source-' + id)
      }
      return plan
    },
    implement_change: () => {
      reports++
      assert.ok(reports <= 2, 'Remapping must not enter repeated implementation')
      return {...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
        ...(plans === 1 ? [{component: 'web', root: 'prepared:one', sources: [], resources: resources.map(item => item.uri)}]
          : resources.map(item => ({component: item.uri, root: 'prepared:one', sources: [], resources: [item.uri]})))]}
    },
    inspect_agent: input => input.target.startsWith('prepared:') ? {...retained(input.target), resources}
      : {executionId: input.target, root: 'prepared:one', calls: [], outcome: {status: 'completed', content: 'HELLO'}},
    review_requirement: input => input.requirement?.id === 'source-web'
      ? {isError: true, content: {error: {type: 'context_length_exceeded', input_bytes: 73241, max_input_bytes: 64000}}}
      : {decision: 'accepted'},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(plans, 2)
  assert.equal(reports, 2, 'One initial report and one remapping, without an obsolete component repair loop')
  assert.deepEqual(run.result.report.artifacts.map((item: any) => item.component), ['worker', 'markup', 'style', 'script'])
  assert.ok(run.result.report.artifacts.every((item: any) => item.root === 'prepared:one'))
  const reviews = run.calls.filter(call => call.name === 'review_requirement' && call.input.phase === 'source')
  assert.equal(reviews.filter(call => call.input.requirement.id === 'source').length, 1, 'Unchanged acceptance survives')
  for (const resource of resources) {
    const review = reviews.find(call => call.input.requirement.id === 'source-' + resource.uri)!
    assert.deepEqual(review.input.material[0].resources, [resource], 'No retained byte is lost in the split')
  }
})

test('a replan or blocked decision can escape an invalid mapping without replacing validated work', async t => {
  for (const decision of ['replan', 'blocked']) await t.test(decision, async t => {
    let plans = 0, reports = 0, reviews = 0
    const run = await runDevelopment(t, {
      plan_development: input => {
        if (++plans > 1) {
          assert.equal(input.proposal.decision, decision)
          assert.equal(input.proposal.artifacts[0].component, 'undeclared')
          assert.equal(input.artifacts[0].component, 'worker')
          assert.ok(input.feedback[0].receipt.callId)
        }
        return simplePlan()
      },
      implement_change: () => {
        assert.ok(++reports <= 2, 'Honor an explicit exit rather than demand another report')
        return reports === 1 ? simpleCandidate() : {...simpleCandidate(), decision,
          summary: 'The proposed component mapping cannot satisfy the accepted plan.',
          artifacts: [{...simpleCandidate().artifacts[0]!, component: 'undeclared'}]}
      },
      review_requirement: input => ({decision: input.phase === 'behavior' && ++reviews === 1 ? 'revise' : 'accepted'}),
    })
    assert.equal(run.result.transition, decision === 'replan' ? 'complete' : 'blocked', JSON.stringify(run.result))
    assert.equal(plans, decision === 'replan' ? 2 : 1)
    assert.equal(reports, 2, 'Do not demand a valid report before honoring its explicit planning/capability decision')
    assert.deepEqual(run.result.report.artifacts, simpleCandidate().artifacts)
    assert.equal(run.result.carry.proposal.artifacts[0].component, 'undeclared', 'Retain the unvalidated report separately')
  })
})

test('nonconsecutive invalid candidate mappings return to planning even when their order and prose change', async t => {
  let plans = 0, reports = 0
  const run = await runDevelopment(t, {
    plan_development: input => {
      if (++plans > 1) {
        assert.equal(reports, 3, 'A -> B -> A must stop the report correction cycle')
        assert.match(JSON.stringify(input.feedback), /unknown or repeated/)
      }
      return simplePlan()
    },
    implement_change: () => {
      reports++
      if (reports > 3) return simpleCandidate()
      const parts = ['worker', reports === 2 ? 'unknown-b' : 'unknown-a']
        .map(component => ({...simpleCandidate().artifacts[0]!, component}))
      if (reports === 3) parts.reverse()
      return {...simpleCandidate(), summary: 'New report wording ' + reports, artifacts: parts}
    },
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(plans, 2)
  assert.equal(reports, 4)
})

test('replanning cannot silently omit retained content or a still-active component', async t => {
  let plans = 0, reports = 0
  const run = await runDevelopment(t, {
    plan_development: () => {
      const plan = simplePlan()
      if (++plans > 1) {
        plan.components.push({id: 'new', contract: 'New library.', dependsOn: []})
        plan.requirements.push({id: 'new-source', kind: 'source', description: 'New source.', procedure: 'Read source.', components: ['new']})
        plan.changes.unshift({id: 'new-change', description: 'Add library.', components: ['new'], requirements: ['new-source'], dependsOn: []})
      }
      return plan
    },
    implement_change: input => {
      reports++
      if (reports === 1) return simpleCandidate()
      if (reports === 2) return {...simpleCandidate(), decision: 'replan'}
      if (reports === 3) return {...simpleCandidate(), artifacts: [{component: 'new', root: 'prepared:library', sources: ['notes'], resources: []}]}
      if (reports === 4) assert.match(input.feedback[0], /completed component was omitted/)
      return {...simpleCandidate(), artifacts: [...simpleCandidate().artifacts,
        {component: 'new', root: 'prepared:library', sources: ['notes'], resources: []}]}
    },
    inspect_agent: input => input.target === 'prepared:library' ? {...retained(input.target), sources: [{definition: {name: 'notes'}, instructions: 'Complete library.'}]}
      : input.target.startsWith('prepared:') ? retained(input.target)
      : {executionId: input.target, root: 'prepared:one', calls: [], outcome: {status: 'completed', content: 'HELLO'}},
    review_requirement: input => ({decision: input.phase === 'behavior' && reports === 1 ? 'revise' : 'accepted'}),
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(reports, 4, 'The corrected mapping retains the earlier ready implementation without an extra report')
  assert.equal(run.result.report.artifacts.length, 2)
})

test('complete observations survive changed component labels and review kind without transferring acceptance', async t => {
  let plans = 0, observations = 0
  const readers = new Set<string>()
  const exact = {id: 'recorded-result', name: 'operation', status: 'completed', args: {count: 8},
    outcome: {status: 'completed', content: {count: 9}}}
  const run = await runDevelopment(t, {
    plan_development: () => {
      const plan = simplePlan()
      if (++plans > 1) {
        plan.components[0]!.id = 'renamed'
        plan.requirements.forEach(item => {item.components = ['renamed']})
        plan.requirements[1]!.kind = 'integration'
        plan.changes[0]!.components = ['renamed']
      }
      return plan
    },
    implement_change: () => ({...simpleCandidate(), artifacts: [{...simpleCandidate().artifacts[0]!, component: plans > 1 ? 'renamed' : 'worker'}]}),
    observe_requirement: input => {
      if (++observations === 1) return {summary: 'Observed the complete input and incorrect result.', tests: [], limitations: []}
      assert.deepEqual(input.previousObservations[0].calls, [exact])
      return {summary: 'Reuse the whole earlier observation.', tests: [], evidence: [exact.id], limitations: []}
    },
    inspect_agent: input => {
      if (input.target.startsWith('prepared:')) return retained(input.target)
      readers.add(input.target)
      return {executionId: input.target, calls: input.target === [...readers][0] ? [exact] : [], more: false}
    },
    review_requirement: input => input.phase === 'behavior'
      ? {isError: true, content: {error: {type: 'context_length_exceeded'}}} : {decision: 'accepted'},
  })
  assert.equal(run.result.transition, 'complete', JSON.stringify(run.result))
  assert.equal(observations, 2)
  const review = run.calls.find(call => call.name === 'review_requirement' && call.input.phase === 'integration')!
  assert.deepEqual(review.input.observation.calls, [exact])
  assert.equal(review.input.acceptance.filter((item: any) => item.id === 'behavior').length, 0)
})
