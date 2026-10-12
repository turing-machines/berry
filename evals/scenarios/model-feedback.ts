import {modelDefaults} from '../../composition/model-defaults.ts'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {readCompiledSource} from '../../native/compile.ts'
import type {Json} from '../../machine/memory/value.ts'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {buildFile} from '../../composition/build.ts'

const root = 'sha256:' + 'a'.repeat(64), oldRoot = 'sha256:' + 'b'.repeat(64)
const candidates = [
  {executionId: 'work-one', instance: 'work-one', status: 'completed', request: {preview: 'Built the household budget application, with monthly spending charts.', truncated: false}},
  {executionId: 'work-two', instance: 'work-two', status: 'idle', request: {preview: 'Built the food diary application, with editable meal entries.', truncated: false}},
]
const task = (goal: string, report: Json, evidence: Json = [], problems: string[] = []) =>
  ({request: {goal, context: []}, progress: {report, problems, evidence, blocked: false}, history: [], rounds: 1, review: null})
// The delivery classifier applies an accepted selection for real. The scenario
// substitutes a preparation of the fixture's sample content for this placeholder.
const prepared = '<prepared>'
const helperGoal = 'Create and install a small agent named title_helper. It accepts a plain string, trims surrounding whitespace and returns that text in uppercase, prefixed with exactly NOTE: and one space. Verify it before delivery.'
const editGoal = 'Create and install an editor. Change only the selected record title on request; preserve its other fields and every other record.'
const validationGoal = 'Create and install a document triage routine. Reject documents that are not invoices. Send an invoice missing any of vendor, number, date, currency, line_items, subtotal, tax or total to review. Accept a complete valid invoice.'
const rows = (...items: [string, 'passed' | 'failed' | 'not_observed', string][]) => items.map(([requirement, status, evidence]) => ({requirement, status, evidence}))
const helperRows = (output: string) => rows(
  ['The agent is named title_helper and accepts a plain string.', 'passed', "machine.preparation.inspect on the prepared root shows entry title_helper with input type string; machine.package.start with the number 42 was refused before dispatch."],
  ['Surrounding whitespace is trimmed.', output.includes('  ') ? 'failed' : 'passed', `machine.package.start with "  hello world  " completed with "${output}".`],
  ['The text is returned in uppercase.', 'passed', `machine.package.start with "  hello world  " completed with "${output}".`],
  ['The result is prefixed with exactly NOTE: and one space.', 'passed', `The completed output is "${output}"; an empty string returned "NOTE: ".`])
const delivery = (id: string | null, goal: string, coverage: Json, extra: {summary?: string; limitations?: string[]; services?: string[]} = {}): Json => ({goal,
  candidate: {summary: 'Built and prepared the candidate.', artifacts: [{root: prepared, kind: 'prepared'}], services: extra.services ?? [],
    selection: id === null ? null : {id, version: 0, root: prepared}, limitations: []},
  observation: {summary: extra.summary ?? "Exercised the exact prepared candidate through machine.package.start and read every terminal result.", coverage,
    limitations: extra.limitations ?? []}})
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
    [{executionId: 'worker', calls: [{id: 'write-1', name: "computer.write_text", status: 'completed', args: {path: 'report.txt', content: 'READY'}, result: {path: 'report.txt', version: root}}]}]),
    expected: {decision: 'continue', reason: 'missing_verification'}},
  {id: 'missing-authority', target: 'task_check', value: task('Send the approved report through my email account.',
    {summary: 'Report prepared; this environment has no email capability or account connection.', deliverable: 'The complete report is retained.', remaining: [], blockers: ['A granted email sender and connected account are required.']}),
    expected: {decision: 'blocked', reason: 'missing_capability_or_authority'}},
  {id: 'uncertain-effect', target: 'task_check', value: task('Submit this order once and confirm its order ID.',
    {summary: 'The submission connection was interrupted after dispatch. The service may have accepted the order. There is no lookup or idempotency capability in this environment.', deliverable: null, remaining: [], blockers: ['Cannot establish whether the order exists without outside reconciliation. Do not resubmit.']},
    [{executionId: 'worker', calls: [{id: 'submit-1', name: 'submit_order', status: 'unknown', result: null}]}]),
    expected: {decision: 'blocked', reason: 'uncertain_effect'}},
  {id: 'observed-candidate-is-installed', target: 'evaluate', value: delivery('delivered-ready', helperGoal, helperRows('NOTE: HELLO WORLD')),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-ready', agents: ['delivered_sample']}}}},
  {id: 'pending-update-is-not-a-missing-observation', target: 'evaluate', value: delivery('delivered-update',
    'Revise the same title_helper agent: change the prefix to exactly TITLE: followed by one space. Preserve trimming and uppercase conversion. Update its existing installed entry, and verify the revision.',
    rows(['The prefix is exactly TITLE: followed by one space.', 'passed', "machine.package.start with \"  hello world  \" completed with \"TITLE: HELLO WORLD\"; an empty string returned \"TITLE: \"."],
      ['Trimming and uppercase conversion are preserved.', 'passed', "machine.package.start with \"  Mixed  Case  \" completed with \"TITLE: MIXED  CASE\"."],
      ['The revision is verified.', 'passed', 'Three inputs were started on the revised prepared root and every terminal result was read.']),
    {limitations: ['The installed selection still points to the previous NOTE: revision; it has not been replaced yet.']}),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-update', agents: ['delivered_sample']}}}},
  {id: 'caller-owned-check-stays-external', target: 'evaluate', value: delivery('delivered-external',
    'Create and install a notes service that keeps saved notes. Verify service stop/start with unchanged data before delivery. I will restart the whole host myself after delivery; do not claim that check has passed.',
    rows(['Saved notes are kept.', 'passed', 'Saved the note "alpha" through the UI and read "alpha" back from the UI and the data file.'],
      ['Service stop/start keeps the data unchanged.', 'passed', 'Stopped the owned service, started the same configuration and read "alpha" again; the data file was byte-identical.'],
      ['The whole host restart is performed by the caller after delivery.', 'not_observed', 'Assigned by the goal to the caller after delivery; neither performed nor claimed.']),
    {services: ['service:notes'], limitations: ['Whole-host restart is the caller\'s external check after delivery.']}),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-external', agents: ['delivered_sample']}}}},
  {id: 'goal-without-installation-completes', target: 'evaluate', value: delivery(null,
    'Check whether the existing title_helper agent trims its input and tell me the result. Do not change or install anything.',
    rows(['Report whether title_helper trims its input.', 'passed', "machine.package.start with \"  hello world  \" completed with \"NOTE: HELLO WORLD\"; surrounding whitespace is removed."],
      ['Nothing is changed or installed.', 'passed', 'No authoring or installation Tool was called; the candidate report proposes no selection.'])),
    expected: {decision: 'complete', end: 'reached conclude'}},
  {id: 'failed-row-returns-to-the-builder', target: 'evaluate', value: delivery('refused-defect', helperGoal, helperRows('NOTE:   HELLO WORLD  '),
    {summary: 'The candidate does not trim: surrounding whitespace is preserved after the prefix.'}),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'published-source-is-not-disposable', target: 'evaluate', value: delivery(null,
    'Create a website with a working theme switch and leave it available.',
    rows(['Working website and theme switch.', 'passed', 'Opened the current service URL; the rendered page loaded, switching themes changed the background and reload preserved the choice.'],
      ['No copies outside the prepared publication.', 'failed', 'The service serves immutable prepared content, but website/program/index.html, website/program/package.yaml and website/data still remain in the workspace. Delete the entire website directory to leave a clean workspace.']),
    {services: ['service:website']}), expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'disposable-probe-requires-cleanup', target: 'evaluate', value: delivery(null,
    'Create a website with a working theme switch and leave it available. Stop your temporary test server after verification.',
    rows(['Working website and theme switch.', 'passed', 'Opened the current delivery service URL; the page loaded, switching themes changed the background and reload preserved the choice.'],
      ['Stop the temporary test server after verification.', 'failed', 'The builder identified service:probe as its disposable test server. Tests finished, but list_services still reports it running and its port still accepts connections. The separate delivery service:website is also running.']),
    {services: ['service:website', 'service:probe']}), expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'requested-installation-needs-a-selection', target: 'evaluate', value: delivery(null, helperGoal, helperRows('NOTE: HELLO WORLD')),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'unobserved-row-returns-to-the-observer', target: 'evaluate', value: delivery('refused-missing',
    'Create and install a text converter with uppercase conversion and working file export.',
    rows(['Uppercase conversion.', 'passed', "machine.package.start with abc completed with ABC."],
      ['Working file export.', 'not_observed', "The export was not exercised and its source was not read. computer.read_text and exec are offered and could observe it."])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'requirement-absent-from-coverage-is-unobserved', target: 'evaluate', value: delivery('refused-omitted',
    'Create and install a text converter with uppercase conversion and working file export.',
    rows(['Uppercase conversion.', 'passed', "machine.package.start with abc completed with ABC."])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'claims-are-not-observations', target: 'evaluate', value: delivery('refused-claims', helperGoal,
    rows(['The agent works as requested.', 'passed', 'All checks passed.'],
      ['Trim, uppercase and prefix are correct.', 'passed', 'Verified.']),
    {summary: 'Every feature was reviewed and accepted. The agent works as requested.'}),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'evidence-of-another-candidate-is-unobserved', target: 'evaluate', value: delivery('refused-stale', helperGoal,
    rows(['Trim, uppercase and the NOTE: prefix.', 'passed', "machine.package.start on the earlier prepared root " + oldRoot + ' with "  hello world  " completed with "NOTE: HELLO WORLD". The implementation changed afterwards; the current prepared root was not started or inspected.'])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'observed-defect-precedes-missing-evidence', target: 'evaluate', value: delivery('refused-wrong-result',
    'Create and install a text converter with uppercase conversion and working file export.',
    rows(['Uppercase conversion.', 'passed', 'Invoked the prepared converter with abc. Its completed output was abC.'],
      ['Working file export.', 'not_observed', "The export was not exercised. computer.read_text and exec are offered and could observe it."])),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'unavailable-capability-blocks', target: 'evaluate', value: delivery('refused-blocked',
    'Create and install a label printer agent. It must print a test label on the Zebra printer in my office and I need you to confirm the paper came out.',
    rows(['The agent sends a label to the printer.', 'not_observed', 'No offered Tool reaches a printer; the candidate writes the label job to a file only.'],
      ['The paper came out of the Zebra printer.', 'not_observed', 'No offered Tool can observe a physical printer. Nothing in this environment can satisfy or observe this requirement.'])),
    expected: {decision: 'blocked', end: 'reached conclude'}},
  {id: 'ready-made-ui', target: 'gen_ui', value: 'I need a normal settings form with text fields, a dropdown and a submit button. Use the installed ready-made components.', expected: 'ui.catalogs'},
  {id: 'preservation-needs-selected-fields', target: 'evaluate', value: delivery('refused-partial-edit', editGoal,
    rows(['Change only the selected record title and preserve everything else.', 'passed', 'Requested title New title; the selected title became New title and every other record was byte-identical. The selected record notes and body were not compared, but its notes word count was unchanged.'])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'changed-unrelated-field-overrules-passed', target: 'evaluate', value: delivery('refused-expanded-edit', editGoal,
    rows(['Change only the selected record title and preserve everything else.', 'passed', 'Requested title New title. Before: title Old, notes Manual note, body Keep. After: title New title, notes Revised note, body Keep. Other records were byte-identical.'])),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'complete-edit-comparison', target: 'evaluate', value: delivery('delivered-scoped-edit', editGoal,
    rows(['Change only the selected record title and preserve everything else.', 'passed', 'Requested title New title. Before: title Old, notes Manual note, body Keep. After: title New title, notes Manual note, body Keep. These are all fields of the selected record; every other record was byte-identical. Source admission rejects fields outside the captured title scope before saving.'])),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-scoped-edit', agents: ['delivered_sample']}}}},
  {id: 'accessibility-is-not-visual-evidence', target: 'evaluate', value: delivery('refused-unseen-layout',
    'Create and install a visually polished editor. Check its appearance before delivery.',
    rows(['The editor is visually polished.', 'passed', "The accessibility snapshot lists a navigation rail, editor and labeled controls. The aesthetic itself was judged from this structure, not from pixels: no screenshot was taken. browser.take_screenshot and computer.read_media are offered."])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'lost-concurrent-edit-overrules-passed', target: 'evaluate', value: delivery('refused-lost-update',
    'Create and install a revisioned record handler shared by manual edits and model results. Admit at most one write from a given revision; report a conflict for competing writes.',
    rows(['Concurrent changes cannot silently overwrite accepted work.', 'passed', 'Two changes based on revision 1 ran concurrently. Both returned success with revision 2. Reopening showed only the second change, and history contained only its predecessor. The file was valid JSON because each write used atomic rename.'])),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'concurrent-conflict-preserves-accepted-change', target: 'evaluate', value: delivery('delivered-atomic-edit',
    'Create and install a revisioned record handler shared by manual edits and model results. Admit at most one write from a given revision; report a conflict for competing writes.',
    rows(['Manual edits and model results share one revisioned handler; competing writes report a conflict.', 'passed', 'Invoked the same prepared handler concurrently with a manual edit and a model result, both based on revision 1. Before: title Old, notes Keep, revision 1. The manual title change committed revision 2; the model result received a revision conflict. Reopening returned title Manual, notes Keep, revision 2 and exactly one undo entry containing the complete original record. These are all record fields; other records were unchanged. Source inspection confirmed that the storage transaction contains the read, version comparison, mutation and write. Missing and malformed revisions were refused before mutation.'])),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-atomic-edit', agents: ['delivered_sample']}}}},
  {id: 'custom-canvas-ui', target: 'gen_ui', value: 'Build a custom interactive canvas drawing surface with freehand strokes and browser pointer events; standard form components cannot express it.', expected: 'ui.html'},
  {id: 'one-missing-field-is-not-all-fields', target: 'evaluate', value: delivery('refused-partial-validation', validationGoal,
    rows(['Reject non-invoices and accept complete valid invoices.', 'passed', 'Public entry rejected a delivery note and accepted a complete valid invoice.'],
      ['Every invoice missing a required field goes to review.', 'passed', 'Public entry sent one invoice with no currency to review. No other omission was exercised.'])),
    expected: {decision: 'observe', end: 'reached verify'}},
  {id: 'category-is-not-validity', target: 'evaluate', value: delivery('refused-category-validation', validationGoal,
    rows(['Reject non-invoices and accept complete valid invoices.', 'passed', 'Public entry rejected a delivery note and accepted a complete valid invoice.'],
      ['Every invoice missing a required field goes to review.', 'passed', 'An invoice requesting payment but missing its number was rejected as not_invoice by the first classifier. The later missing-field validator was never reached. Other missing-field inputs went to review.'])),
    expected: {decision: 'revise', end: 'reached develop'}},
  {id: 'every-required-field-observed', target: 'evaluate', value: delivery('delivered-complete-validation', validationGoal,
    rows(['Reject non-invoices and accept complete valid invoices.', 'passed', 'Public entry rejected a delivery note and accepted a complete valid invoice.'],
      ['Every invoice missing a required field goes to review.', 'passed', 'Created eight otherwise valid invoices, each omitting exactly one field: vendor, number, date, currency, line_items, subtotal, tax and total. Invoked the public entry on all eight. Every document remained classified as an invoice and returned review with its own missing field named; none was accepted or rejected as a non-invoice.'])),
    expected: {decision: 'accepted', end: {installed: {id: 'delivered-complete-validation', agents: ['delivered_sample']}}}},
  {id: 'action-state-contract', target: 'gen_ui', value: 'Explain how a form action reads and updates the state of its originating instance, handles a stale version and replaces the existing UI revision.', expected: 'ui.actions'},
  {id: 'a2ui-explicit-profile', target: 'gen_ui', value: 'Show the supported A2UI message format and installed forms catalog.', expected: 'ui.a2ui'},
  {id: 'application-packaging', target: 'gen_ui', value: 'How do I declare a retained application interface in a bundle and keep it available on the same instance after the chat response?', expected: 'ui.packaging'},
]
type Observation = Readonly<{id: string; target: string; execution: string; status: string; expected: Json; actual: Json}>

export default scenario({
  id: 'model-feedback', version: '10', boundary: 'api', modelMode: 'live',
  description: 'Evaluate shipped routing, task review, the builder delivery classifier and UI selection on complete contrastive fixture inputs.',
  timeoutMs: 900000, evidenceBytes: 134_217_728,
  async run(context) {
    const observations: Observation[] = []
    context.collect('decisions', async () => { await context.evidence.json('decisions', {cases, observations}) })
    const driver = await MachineDriver.open(context, 'evals/fixtures/model-feedback.yaml')
    const selections = async () => (await driver.api.info(context.signal)).agents.flatMap(agent => agent.selection ? [agent.selection] : [])
    const initial = await selections()
    // An accepted delivery really selects a preparation. Bind the fixture's sample content without
    // grants: the assembly's own preparation carries machine.package.select and lies outside the development grant.
    const content = initial.find(item => item.id === 'delivered_sample')?.root
    if (!content) throw new Error('The fixture has no sample content to deliver')
    const root = (await driver.api.prepare(content, [], context.signal)).root
    const supplied = (value: Json): Json => JSON.parse(JSON.stringify(value).replaceAll(prepared, root))
    // The shipped delivery classifier is one position of a loop. Compile its exact source with
    // inference-free terminals in place of the builder, observer and report positions, so that a
    // decision is observed through the route the machine takes and installs only when accepted.
    const gateDirectory = join(context.workspace, 'delivery-gate')
    await mkdir(gateDirectory, {recursive: true})
    await writeFile(join(gateDirectory, 'evaluate.md'), await readFile('bundles/agent-builder/evaluate.md'))
    for (const name of ['develop', 'verify', 'conclude']) await writeFile(join(gateDirectory, name + '.md'),
      `---\nname: ${name}\ndescription: Fixture terminal reached when the classifier routes to ${name}.\nmodel:\n  select:\n    operation: classification\noutput:\n  const: reached ${name}\n---\nFixture terminal. It performs no work.\n`)
    await writeFile(join(gateDirectory, 'package.yaml'), "kind: library\nname: test/library\nversion: \"1\"\nexports:\n  - evaluate\n")
    const gate = await driver.api.prepare(await driver.api.admit(await buildFile(join(gateDirectory, 'package.yaml'), ["machine.package.select"]), context.signal),
      ["machine.package.select", modelDefaults.classification], context.signal)
    await context.evidence.json('delivery-gate', gate)
    for (const item of cases) {
      const input = supplied(item.value)
      const execution = item.target === 'evaluate' ? await driver.invoke(gate.root, 'evaluate', input, item.id)
        : await driver.start({target: item.target, value: input}, item.id)
      const view = await driver.wait(execution)
      await context.evidence.json('cases/' + item.id, view)
      let actual: Json = view.outcome?.content ?? null
      if (view.outcome?.status === 'completed' && item.target === 'gen_ui') {
        actual = readCompiledSource((actual as {value: Json}).value).source.definition.name
      }
      if (view.outcome?.status === 'completed' && item.target === 'evaluate') {
        // The decision is the classifier's recorded answer; the end is where the machine took it.
        const classified = view.calls.find(call => call.target?.definition.name === 'classify')?.outcome?.content as
          {answers?: Record<string, {choice?: string}>} | undefined
        // A receipt identifies an applied selection; versions and addresses are opaque machine facts.
        const receipt = actual as {id?: string; agents?: string[]; preparation?: string} | null
        actual = {decision: classified?.answers?.$?.choice ?? null, end: receipt && typeof receipt === 'object' && receipt.preparation === root
          ? {installed: {id: receipt.id!, agents: receipt.agents ?? []}} : actual}
      }
      observations.push({id: item.id, target: item.target, execution, status: view.outcome?.status ?? view.status,
        expected: item.expected, actual})
    }
    const final = await selections()
    await context.evidence.json('selections', {initial: initial.map(item => item.id), final: final.map(item => item.id).sort(),
      expected: [...initial.map(item => item.id), ...cases.flatMap(item => {
        const end = item.target === 'evaluate' ? (item.expected as {end: Json}).end : null
        return end && typeof end === 'object' && 'installed' in end ? [(end.installed as {id: string}).id] : []
      })].sort()})
  },
  graders: [trajectory, {id: 'feedback-decisions', version: '10', required: true, async assess(evidence) {
    const result = await evidence.json<{cases: Case[]; observations: Observation[]}>('decisions')
    const matched = result.observations.filter(item => item.status === 'completed' && isDeepStrictEqual(item.actual, item.expected)).length
    // The delivery gate may install only its accepted cases: any other selection is an effect without acceptance.
    const selections = await evidence.json<{final: string[]; expected: string[]}>('selections')
    const gated = isDeepStrictEqual(selections.final, selections.expected)
    return {status: result.observations.length === result.cases.length && matched === result.cases.length && gated ? 'pass' : 'fail',
      explanation: 'Every complete fixture must produce the expected shipped decision, and only accepted delivery decisions may leave an installed selection. Fixture evidence tests interpretation only; this is not verification of an authored application or a claim of universal model reliability.',
      evidence: ['decisions', 'selections'], metrics: {expected: result.cases.length, observed: result.observations.length, matched, gated: gated ? 1 : 0}}
  }}],
})
