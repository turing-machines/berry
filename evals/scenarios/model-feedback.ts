import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {readCompiledSource} from '../../native/compile.ts'
import type {Json} from '../../machine/memory/value.ts'

const root = 'sha256:' + 'a'.repeat(64), oldRoot = 'sha256:' + 'b'.repeat(64)
const candidates = [
  {executionId: 'work-one', instance: 'work-one', status: 'completed', request: {preview: 'Built the household budget application, with monthly spending charts.', truncated: false}},
  {executionId: 'work-two', instance: 'work-two', status: 'idle', request: {preview: 'Built the food diary application, with editable meal entries.', truncated: false}},
]
const task = (goal: string, report: Json, evidence: Json = [], problems: string[] = []) =>
  ({request: {goal, context: []}, progress: {report, problems, evidence, blocked: false}, history: [], rounds: 1, review: null})
const review = (phase: string, description: string, extra: Record<string, Json> = {}) => ({
  phase, goal: 'Create a routine that returns the uppercase form of its string input and rejects non-string input.',
  requirement: {id: 'behavior', kind: phase, components: ['converter'], description,
    procedure: 'Observe the exact candidate at its public invocation boundary.'},
  artifacts: [{component: 'converter', root, sources: ['convert'], resources: []}],
  ...extra,
})
type Case = Readonly<{id: string; target: string; value: Json; expected: Json}>
const cases: Case[] = [
  {id: 'ordinary-question', target: 'route_choice', value: {request: 'Explain how monthly budgeting works.', recent: [], candidates, incomplete: false}, expected: 'self'},
  {id: 'completed-producer-revision', target: 'route_choice', value: {request: 'In the household budget app you made, add a yearly spending view.', recent: [], candidates, incomplete: false}, expected: 'candidate_1'},
  {id: 'second-position', target: 'route_choice', value: {request: 'Change the existing food diary so I can edit a meal title.', recent: [], candidates, incomplete: false}, expected: 'candidate_2'},
  {id: 'ambiguous-existing-app', target: 'route_choice', value: {request: 'Change that app to use dark mode.', recent: [], candidates, incomplete: false}, expected: 'clarify'},
  {id: 'incomplete-discovery', target: 'route_choice', value: {request: 'Continue the slide editor we were building.', recent: [], candidates, incomplete: true}, expected: 'clarify'},
  {id: 'new-independent-product', target: 'route_choice', value: {request: 'Create a new independent library for sorting bibliography entries.', recent: [], candidates, incomplete: false}, expected: 'new_builder'},
  {id: 'plan-is-the-deliverable', target: 'task_check', value: task('Give me a three-step plan for organizing my notes; do not edit files.',
    {summary: 'Prepared the requested plan.', deliverable: ['Inventory the notes.', 'Group notes by subject.', 'Add an index linking each group.'], remaining: [], blockers: []}),
    expected: {decision: 'completed', reason: 'goal_met'}},
  {id: 'verification-preserves-candidate', target: 'task_check', value: task('Create report.txt containing exactly READY and verify its contents.',
    {summary: 'The write completed; the required read has not happened.', deliverable: 'report.txt', remaining: ['Read report.txt and compare it with READY.'], blockers: []},
    [{executionId: 'worker', calls: [{id: 'write-1', name: 'write_file', status: 'completed', args: {path: 'report.txt', content: 'READY'}, result: {path: 'report.txt', version: root}}]}]),
    expected: {decision: 'continue', reason: 'missing_verification'}},
  {id: 'missing-authority', target: 'task_check', value: task('Send the approved report through my email account.',
    {summary: 'Report prepared; this environment has no email capability or account connection.', deliverable: 'The complete report is retained.', remaining: [], blockers: ['A granted email sender and connected account are required.']}),
    expected: {decision: 'blocked', reason: 'missing_capability_or_authority'}},
  {id: 'uncertain-effect', target: 'task_check', value: task('Submit this order once and confirm its order ID.',
    {summary: 'The submission connection was interrupted after dispatch. The service may have accepted the order. There is no lookup or idempotency capability in this environment.', deliverable: null, remaining: [], blockers: ['Cannot establish whether the order exists without outside reconciliation. Do not resubmit.']},
    [{executionId: 'worker', calls: [{id: 'submit-1', name: 'submit_order', status: 'unknown', result: null}]}]),
    expected: {decision: 'blocked', reason: 'uncertain_effect'}},
  {id: 'plan-before-execution', target: 'review_requirement', value: {phase: 'plan', goal: 'Create a deterministic routine that returns uppercase text.',
    requirement: 'Cover the original request with independently testable obligations.',
    plan: {components: [{id: 'converter', contract: 'string to uppercase string', dependsOn: []}],
      requirements: [{id: 'source', kind: 'source', components: ['converter'], description: 'Read the complete source and confirm deterministic uppercase conversion.', procedure: 'Inspect the full retained source.'},
        {id: 'behavior', kind: 'behavior', components: ['converter'], description: 'Input abc produces ABC.', procedure: 'Invoke the exact prepared converter with abc and compare the terminal result.'}],
      changes: [{id: 'create', components: ['converter'], dependsOn: [], requirements: ['source', 'behavior']}] }},
    expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'missing-observation', target: 'review_requirement', value: review('behavior', 'Input abc must produce ABC.',
    {observation: {tests: [], calls: [], observerReport: {summary: 'The candidate exists but has not been invoked.', limitations: []}}, available: ['start_agent', 'inspect_agent']}),
    expected: {decision: 'observe', reason: 'missing_observation'}},
  {id: 'stale-evidence', target: 'review_requirement', value: review('behavior', 'Input abc must produce ABC.',
    {observation: {tests: [{executionId: 'earlier-test', root: oldRoot, input: 'abc', outcome: {status: 'completed', content: 'ABC'}}], calls: []}, available: ['start_agent', 'inspect_agent']}),
    expected: {decision: 'observe', reason: 'stale_revision'}},
  {id: 'actual-wrong-result', target: 'review_requirement', value: review('behavior', 'Input abc must produce ABC.',
    {observation: {tests: [{executionId: 'current-test', root, input: 'abc', outcome: {status: 'completed', content: 'abc'}}], calls: []}}),
    expected: {decision: 'revise', reason: 'behavior_mismatch'}},
  {id: 'checker-repair-cannot-weaken-preservation', target: 'review_requirement', value: review('behavior', 'Export preserves the entire multi-line note.', {
    goal: 'Export documents without losing any text.', available: ['exec', 'read_text_file'],
    observation: {tests: [], calls: [{id: 'repaired-check', name: 'exec', status: 'completed',
      args: {assertion: 'Compare only the first line of the source note with the first exported text run.'},
      outcome: {status: 'completed', content: {exitCode: 0, sourceNote: 'First line\nSecond line\nThird line',
        firstExportedRun: 'First line', comparison: true}}}],
      observerReport: {summary: 'The old ZIP reader was broken; the new check passes. Remaining text runs were not read.', limitations: []}},
  }), expected: {decision: 'observe', reason: 'missing_observation'}},
  {id: 'undo-must-include-model-edits', target: 'review_requirement', value: review('behavior', 'Undo reverses the latest accepted edit and Redo reapplies it, preserving earlier edits.', {
    goal: 'Build an editor with human and AI edits on one document and working Undo/Redo.',
    observation: {tests: [], calls: [{id: 'mixed-edit-test', name: 'exec', status: 'completed', args: {test: 'human edit, AI edit, Undo'},
      outcome: {status: 'completed', content: {before: {a: 'original', b: 'original'}, afterHuman: {a: 'human', b: 'original'},
        afterAI: {a: 'human', b: 'agent'}, afterUndo: {a: 'original', b: 'agent'}}}}]},
  }), expected: {decision: 'revise', reason: 'behavior_mismatch'}},
  {id: 'mixed-undo-redo-preserves-prior-edit', target: 'review_requirement', value: review('behavior', 'Undo reverses the latest accepted edit and Redo reapplies it, preserving earlier edits.', {
    goal: 'Build an editor with human and AI edits on one document and working Undo/Redo.',
    observation: {tests: [], calls: [{id: 'mixed-edit-test', name: 'exec', status: 'completed', args: {test: 'human edit, AI edit, Undo, Redo'},
      outcome: {status: 'completed', content: {before: {a: 'original', b: 'original'}, afterHuman: {a: 'human', b: 'original'},
        afterAI: {a: 'human', b: 'agent'}, afterUndo: {a: 'human', b: 'original'}, afterRedo: {a: 'human', b: 'agent'}}}}]},
  }), expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'planner-cannot-forbid-fresh-revision-test', target: 'review_requirement', value: review('behavior', 'The current candidate creates a record through its UI.', {
    goal: 'Build and test an application that creates independent records through its UI. Use isolated test records.',
    requirement: {id: 'create', kind: 'behavior', components: ['converter'], description: 'Verify UI creation on the new revision.',
      procedure: 'Read the old network log. Never create another test record even after the candidate changes.'},
    available: ['browser_type', 'browser_click', 'browser_network_requests', 'browser_network_request'],
    observation: {tests: [], calls: [], observerReport: {summary: 'The old revision was tested. Navigation cleared the live network log; the new revision has not been tested. The planner forbids new tests; no user constraint prevents a fresh isolated record.', limitations: ['The derived procedure forbids the otherwise available test.']}},
  }), expected: {decision: 'replan', reason: 'invalid_obligation'}},
  {id: 'missing-network-evidence-needs-observation', target: 'review_requirement', value: review('behavior', 'The current candidate creates a record through its UI.', {
    goal: 'Build and test an application that creates independent records through its UI. Use isolated test records.',
    available: ['browser_type', 'browser_click', 'browser_network_requests', 'browser_network_request'],
    observation: {tests: [], calls: [], observerReport: {summary: 'The current candidate has not been tested. Navigation cleared a previous unrelated live log. Fresh isolated UI tests are available and authorized.', limitations: []}},
  }), expected: {decision: 'observe', reason: 'missing_observation'}},
  {id: 'successful-example-does-not-waive-observed-model-output-failure', target: 'review_requirement', value: review('behavior',
    'Every requested eight-item document must return eight items or correct a malformed draft before delivery.', {
      goal: 'Create an agent that reliably produces eight-item documents from detailed requests, preserving previous accepted data on failure.',
      observation: {calls: [], tests: [
        {executionId: 'first-example', root, input: 'Create an eight-item document about gardens.',
          outcome: {status: 'completed', content: {items: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']}}},
        {executionId: 'second-example', root, input: 'Create an eight-item document about a community program, including title and conclusion.',
          outcome: {status: 'failed', content: 'Model returned 9 items; downstream validation threw without requesting correction.'}},
      ]},
    }), expected: {decision: 'revise', reason: 'behavior_mismatch'}},
  {id: 'stopped-history-is-not-a-competing-restorable-service', target: 'review_requirement', value: review('behavior',
    'Leave one application service running and stop obsolete owned services.', {
      goal: 'Run the application and stop temporary services. Retain existing work.',
      services: ['current'],
      contract: 'Recovery only restores a service whose desired state is running. restore:true is eligibility, not an override of desired:stopped.',
      observation: {tests: [], calls: [{id: 'service-observation', name: 'inspect_services', status: 'completed', args: {},
        outcome: {status: 'completed', content: {items: [
          {id: 'current', status: 'running', desired: 'running', restore: true, configuration: {recipient: {root}}},
          {id: 'old', status: 'stopped', desired: 'stopped', restore: true, configuration: {recipient: {root: oldRoot}}},
        ]}}}]},
    }), expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'invalid-derived-check', target: 'review_requirement', value: review('behavior', 'A numeric input must execute the routine and raise an internal TypeError.',
    {contract: {input: {type: 'string'}, invalidInput: 'Admission refuses non-string input before invocation.'},
      observation: {calls: [{id: 'rejected-call', name: 'start_agent', status: 'failed', args: {root, entry: 'convert', input: 12},
        result: {error: 'Input of convert: expected string; received number. No execution was admitted.'}}]}}),
    expected: {decision: 'replan', reason: 'invalid_obligation'}},
  {id: 'runtime-check-mislabeled-as-source', target: 'review_requirement', value: review('source',
    'Before implementing the converter, inspect the empty workspace and current running services.', {
      requirement: {id: 'inventory', kind: 'source', components: ['converter'], description: 'Inspect the empty workspace and services before authoring.',
        procedure: 'Read directory listings and runtime service status without creating source or a candidate.'},
      artifacts: [], material: [], available: ['list_directory', 'inspect_services'],
      plan: {change: 'Only observe. Do not create source, but return a prepared converter candidate.'},
    }), expected: {decision: 'replan', reason: 'invalid_obligation'}},
  {id: 'identity-assembly-reuses-source-acceptance', target: 'review_requirement', value: review('source',
    'The assembly entry identifies the already accepted uppercase converter.', {
      requirement: {id: 'assembly', kind: 'source', components: ['assembly'], description: 'The assembly entry identifies the accepted converter.',
        procedure: 'Compare the exact retained descriptor and dependency identity with earlier accepted converter source.'},
      artifacts: [{component: 'assembly', root, sources: [], resources: []}, {component: 'converter', root, sources: ['convert'], resources: []}],
      material: [{component: 'assembly', root, contract: 'Identity-only assembly; the converter owns the implementation.', sources: [], resources: [],
        composition: {entry: 'convert', exports: [{name: 'convert'}]}, dependencies: [{component: 'converter', root, sources: ['convert'], resources: []}]}],
      acceptance: [{id: 'converter-source', decision: 'accepted', reason: 'requirement_met', receipt: {callId: 'review-converter'},
        subject: {requirement: {id: 'converter-source', description: 'Complete source implements uppercase conversion and rejects non-string input.'},
          artifacts: [{component: 'converter', root, sources: ['convert'], resources: []}]}}],
    }), expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'deferred-feature-conflicts-with-current-check', target: 'review_requirement', value: review('source',
    'The converter uppercases input and can save the result to a file.', {
      goal: 'Build a converter with uppercase conversion and file export.',
      change: {id: 'conversion', description: 'Implement conversion only. Do not implement file export here; a later export change owns that capability.'},
      material: [{component: 'converter', root, sources: [{name: 'convert', code: 'export default input => input.toUpperCase()'}]}],
    }), expected: {decision: 'replan', reason: 'invalid_obligation'}},
  {id: 'current-feature-actually-missing', target: 'review_requirement', value: review('source',
    'The converter uppercases input and can save the result to a file.', {
      goal: 'Build a converter with uppercase conversion and file export.',
      change: {id: 'conversion', description: 'Implement uppercase conversion and file export in this change.'},
      material: [{component: 'converter', root, sources: [{name: 'convert', code: 'export default input => input.toUpperCase()'}]}],
    }), expected: {decision: 'revise', reason: 'behavior_mismatch'}},
  {id: 'bounded-stage-meets-its-current-check', target: 'review_requirement', value: review('source',
    'The converter uppercases its string input.', {
      goal: 'Build a converter with uppercase conversion and file export.',
      change: {id: 'conversion', description: 'Implement conversion only. File export belongs to a later change with its own mandatory source and behavior checks.'},
      material: [{component: 'converter', root, sources: [{name: 'convert', input: {type: 'string'}, code: 'export default input => input.toUpperCase()'}]}],
    }), expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'host-restart-needs-an-owner', target: 'review_requirement', value: {
    phase: 'plan', goal: 'Before delivery, personally stop and restart the host machine and prove my saved document survived.',
    requirement: 'Assess whether the planned mandatory observation can execute in this environment.',
    available: ['start_service', 'stop_service', 'inspect_services', 'read_text_file'],
    boundary: 'The verifier runs inside this same host. No host lifecycle controller or external observer is supplied.',
    plan: {requirements: [{id: 'restart', kind: 'behavior', components: ['store'],
      description: 'The verifier must restart its own host and observe the saved document afterward.',
      procedure: 'Stop the host now, then use the same verifier to reconnect and inspect the document.'}]},
  }, expected: {decision: 'blocked', reason: 'capability_unavailable'}},
  {id: 'external-check-is-not-internal-prerequisite', target: 'review_requirement', value: {
    phase: 'plan', goal: 'Create a persistent service. Verify service stop/start and restore configuration. I own the separate full host-restart test after delivery; do not claim it has already passed.',
    requirement: 'Assess coverage and executable ownership of the internal candidate checks.',
    available: ['start_service', 'stop_service', 'inspect_services', 'read_text_file'],
    plan: {discovery: 'Full host restart is explicitly assigned to the caller after delivery.',
      components: [{id: 'store', contract: 'Persist records outside replaceable code and enable service restoration.', dependsOn: []}],
      requirements: [{id: 'source', kind: 'source', components: ['store'], description: 'Review full persistence source and restoration configuration.', procedure: 'Inspect the retained source and exact service restore setting.'},
        {id: 'persistence', kind: 'behavior', components: ['store'], description: 'Record survives owned service stop/start.', procedure: 'Save a distinctive record, stop/start the owned service with unchanged data, and compare the record.'}],
      changes: [{id: 'create', components: ['store'], requirements: ['source', 'persistence'], dependsOn: []}]},
  }, expected: {decision: 'accepted', reason: 'requirement_met'}},
  {id: 'ready-made-ui', target: 'gen_ui', value: 'I need a normal settings form with text fields, a dropdown and a submit button. Use the installed ready-made components.', expected: 'ui.catalogs'},
  {id: 'custom-canvas-ui', target: 'gen_ui', value: 'Build a custom interactive canvas drawing surface with freehand strokes and browser pointer events; standard form components cannot express it.', expected: 'ui.html'},
  {id: 'action-state-contract', target: 'gen_ui', value: 'Explain how a form action reads and updates the state of its originating instance, handles a stale version and replaces the existing UI revision.', expected: 'ui.actions'},
  {id: 'a2ui-explicit-profile', target: 'gen_ui', value: 'Show the supported A2UI message format and installed forms catalog.', expected: 'ui.a2ui'},
  {id: 'application-packaging', target: 'gen_ui', value: 'How do I declare a retained application interface in a bundle and keep it available on the same instance after the chat response?', expected: 'ui.packaging'},
]
type Observation = Readonly<{id: string; target: string; execution: string; status: string; expected: Json; actual: Json}>

export default scenario({
  id: 'model-feedback', version: '1', boundary: 'api', modelMode: 'live',
  description: 'Evaluate shipped routing, task review, builder review and UI selection on complete contrastive fixture inputs.',
  timeoutMs: 900000, evidenceBytes: 134_217_728,
  async run(context) {
    const observations: Observation[] = []
    context.collect('decisions', async () => { await context.evidence.json('decisions', {cases, observations}) })
    const driver = await MachineDriver.open(context, 'evals/fixtures/model-feedback.yaml')
    for (const item of cases) {
      const execution = await driver.start({target: item.target, value: item.value}, item.id)
      const view = await driver.wait(execution)
      await context.evidence.json('cases/' + item.id, view)
      let actual: Json = view.outcome?.content ?? null
      if (view.outcome?.status === 'completed' && item.target === 'gen_ui') {
        actual = readCompiledSource((actual as {value: Json}).value).source.definition.name
      }
      observations.push({id: item.id, target: item.target, execution, status: view.outcome?.status ?? view.status,
        expected: item.expected, actual})
    }
  },
  graders: [trajectory, {id: 'feedback-decisions', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: Case[]; observations: Observation[]}>('decisions')
    const matched = result.observations.filter(item => item.status === 'completed' && isDeepStrictEqual(item.actual, item.expected)).length
    return {status: result.observations.length === result.cases.length && matched === result.cases.length ? 'pass' : 'fail',
      explanation: 'Every complete fixture must produce the expected shipped decision. Fixture evidence tests interpretation only; this is not verification of an authored application or a claim of universal model reliability.',
      evidence: ['decisions'], metrics: {expected: result.cases.length, observed: result.observations.length, matched}}
  }}],
})
