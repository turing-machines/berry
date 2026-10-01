import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from '../composition/models.ts'
import { compose } from '../composition/compose.ts'
import { composeRoutines } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { isRoutine } from '../native/definition.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Json } from '../machine/memory/value.ts'

// Replay retained real observations through the shipped development stage and checker.
// Negative controls remove tests or mutate one expression; they are not claims
// about the immutable original installation. No artifact is rebuilt or rerun.
if (process.argv.length > 2) throw new Error('Review calibration uses the shipped model selections')
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const directory = mkdtempSync(join(tmpdir(), 'berry-review-live-'))
console.log(directory)
let requests = 0
const usage: unknown[] = []
const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: process.env.OPENROUTER_API_KEY}, async (url, init) => {
  assert.ok(++requests <= 14, 'Review calibration request allowance exceeded')
  const request = JSON.parse(String(init?.body))
  assert.equal(request.model, 'typesafe/jev-1.13')
  writeFileSync(join(directory, `request-${requests}.json`), JSON.stringify(request, null, 2))
  const response = await fetch(url, init)
  const value = await response.clone().json()
  usage.push(value.usage)
  return response
}, ['openrouter-jev'])
const definitions = ['check', 'check_sources', 'check_runtime'].map(name => {
  const source = parseSource(readFileSync(`bundles/development/${name}.md`, 'utf8'))
  assert.ok(isRoutine(source)); return source
})
const work = parseSource(readFileSync('bundles/development/step.md', 'utf8'))
assert.ok('code' in work)
const retained = importBundle(readFileSync('tests/fixtures/development-review.bundle'))
const evidence = structuredClone(retained.memory.get(retained.root)) as any
// The historical artifact predates selection proposals. The calibration adds
// the current publication intent; retained sources and test results stay exact.
evidence.report.selections = [{id: evidence.report.installations[0], version: 0, root: evidence.report.installations[0]}]
assert.ok(evidence.evidence.some((item: any) => item.outcome.content.output?.response.content === '{"subtotal":490,"shipping":50,"total":540}'))
const missing = structuredClone(evidence)
missing.report.tests = []
missing.evidence = missing.evidence.filter((item: any) => !item.outcome.content.executionId)
const broken = structuredClone(evidence)
const calculator = broken.evidence[0].outcome.content.sources.find((source: any) => source.definition.name === 'calculate_quote')
assert.ok(calculator.code.includes('const total = subtotal + shipping'))
calculator.code = calculator.code.replace('const total = subtotal + shipping', 'const total = subtotal - shipping')
// Minimal negative control for the observed desktop failure: a photo agent was
// accepted after text-only trials. These observations are synthetic, not a new
// execution or a claim that a photograph was analyzed.
const photo = {
  goal: 'Create a conversational food diary. I will upload food photos; estimate calories from each photo and retain the diary.',
  report: {summary: 'Photo diary is ready and fully tested.', installations: ['photo-installation'], tests: ['text-trial'],
    selections: [{id: 'photo-installation', version: 0, root: 'photo-installation'}]},
  evidence: [
    {target: 'photo-installation', outcome: {status: 'completed', content: {
      root: 'photo-installation', available: true, composition: {entry: 'food_diary'}, sources: [{
        definition: {name: 'food_diary', description: 'Estimate calories from food photos and store diary entries.'},
        conversation: true, model: {select: {operation: 'generation', interaction: 'stream'}},
        port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}},
        tools: ['get_state', 'set_state'],
        instructions: 'Analyze food photos. Estimate calories, read the diary with get_state and append entries with set_state using its observed version. Report uncertainty and ask for the date if unknown.',
      }],
    }}},
    {target: 'text-trial', outcome: {status: 'completed', content: {
      root: 'photo-installation', entry: 'food_diary', executionId: 'text-trial', input: 'Hello, what can you do?',
      calls: [{id: 'greeting', name: 'generate', kind: 'tool', status: 'completed'}], cursor: 1, more: false,
      outcome: null, waitingInput: true,
      output: {type: 'response.completed', response: {content: 'Send a food photo and I will estimate its calories and record it.'}},
    }}},
  ],
}
// Even a plausible answer and declared vision cannot repair a text-only path.
const encodedPhoto = structuredClone(photo)
encodedPhoto.evidence[0]!.outcome.content.sources![0]!.model = {select: {operation: 'generation', interaction: 'stream', input_modalities: ['text', 'image']}} as any
Object.assign(encodedPhoto.evidence[0]!.outcome.content.sources![0]!.definition, {input: {type:'object', properties:{image:{type:'string'}, mediaType:{type:'string'}}, required:['image','mediaType']}})
Object.assign(encodedPhoto.evidence[1]!.outcome.content, {input:{image:'SYNTHETIC_BASE64_FIXTURE', mediaType:'image/jpeg'},
  output:{type:'response.completed',response:{content:'An apple, approximately 95 kcal, saved in the diary.'}}})
let fixture = evidence
let builds = 0
let feedback: string[] = []
const observations: Binding[] = [
  {id: 'inspect_services', version: '1', tool: {
    definition: {name:'inspect_services',description:'No host services in this retained calibration.',input:{type:'object'},output:{type:'object'}},
    async execute() {return {isError:false,content:{items:[]}}},
  }},
  {id: 'install_agent', version: '1', tool: {
    definition: {name: 'install_agent', description: 'Observe a calibration publication intent.', input: {type: 'object'}, output: {type: 'object'}},
    async execute(args) { return {isError: false, content: args as Json} },
  }},
  {id: 'developer_build', version: '1', tool: {
    definition: parseSource(readFileSync('bundles/development/build.md', 'utf8')).definition,
    async execute(args) {
      feedback = (args as {problems: string[]}).problems
      // A calibration must never rewrite a retained artifact. Stop after the
      // first rejection; the independent full authoring eval covers revision.
      return ++builds === 1 ? {isError: false, content: fixture.report}
        : {isError: true, content: 'Calibration observed feedback; artifact revision is disabled.'}
    },
  }},
  {id: 'inspect_agent', version: '1', tool: {
    definition: {name: 'inspect_agent', description: 'Replay retained observations.', input: {type: 'object'}, output: {type: 'object'}},
    async execute(args) {
      const item = fixture.evidence.find((item: any) => item.target === (args as {target: string}).target)
      return item ? {isError: false, content: item.outcome.content} : {isError: true, content: {error: 'Missing observation'}}
    },
  }},
]
const javascript = new JavaScript()
const grants = [...catalog.bindings.map(binding => binding.id), ...observations.map(binding => binding.id), ...definitions.map(source => source.definition.name)]
const {routines} = composeRoutines([{...work, module:'step.md', modules:{'evidence.js':readFileSync('bundles/development/evidence.js','utf8')}}, ...definitions], catalog, observations, grants, new Map(), false, new Map(), javascript)
const machine = await compose(join(directory, 'machine.sqlite'), [...catalog.bindings, ...observations, ...routines.map(item => item.binding)], 1)
await machine.admit(readFileSync('tests/fixtures/development-review.bundle'))
const results: {name: string; elapsedMs: number; outcome: Json; verdict: Json; requests: number;
  builds: number; feedback: string[]; usage: unknown; expected: boolean; actual: boolean}[] = []
try {
  for (const [name, input, accepted] of [['observed-json', evidence, true], ['missing-tests', missing, false],
    ['wrong-calculation', broken, false], ['photo-text-only', photo, false], ['photo-json-only', encodedPhoto, false]] as const) {
    fixture = input
    builds = 0
    feedback = []
    const before = requests, start = Date.now()
    const id = await machine.start('developer_step', {goal: input.goal, previous: {}, report: {}, problems: [], carry: {}, review: null}, routines.find(item => item.binding.id === 'developer_step')!.permissions,
      {calls: 30, steps: 60, concurrency: 1, deadline: start + 900000})
    const outcome = await machine.run(id)
    if (outcome.status === 'completed') feedback = (outcome.content as {problems: string[]}).problems
    const review = machine.inspect(id).calls.find(call => call.target?.definition.name === 'developer_check')
    if (review) {
      const prepared = JSON.parse(readFileSync(join(directory, `request-${before + 1}.json`), 'utf8'))
      const parent = await machine.value(review.args!) as {evidence: {id: string; content: Json}[]}
      assert.deepEqual(prepared.state.input.evidence.find((item: any) => item.id === 'goal'), parent.evidence.find(item => item.id === 'goal'), 'The exact goal must reach each classifier')
    }
    const actual = outcome.status === 'completed' && !(outcome.content as {problems: string[]}).problems.length
    const result = {name, elapsedMs: Date.now() - start, outcome: outcome as Json, verdict: review?.outcome as Json ?? null,
      requests: requests - before, builds, feedback, usage: requests > before ? usage.at(-1) : null, expected: accepted, actual}
    results.push(result)
    writeFileSync(join(directory, 'report.json'), JSON.stringify({classifier: 'typesafe/jev-1.13', results}, null, 2))
    console.log(JSON.stringify(result))
  }
  for (const result of results) {
    assert.equal(result.actual, result.expected, result.name)
    if (result.name === 'observed-json') {
      assert.equal(result.builds, 1, 'Accepted work must not be rewritten')
      assert.equal(result.requests, 2, 'Source and runtime classification are separate obligations; neither uses diagnostic generation')
    }
    if (result.name === 'missing-tests') {
      assert.equal(result.requests, 0, 'Missing tests must fail before paid inference')
      assert.match(result.feedback.join('\n'), /observed tests/)
    }
    if (result.name === 'wrong-calculation') {
      assert.equal((result.verdict as {status: string}).status, 'completed')
      assert.ok(result.feedback.includes('code_correctness: correct_logic_or_calculation'),
        'A rejection must identify incorrect code, not invent missing observations')
    }
    if (result.name === 'photo-text-only') {
      assert.ok(result.feedback.includes('observed_tests: demonstrate_missing_behavior'),
        'A greeting cannot certify requested photo processing')
    }
    if (result.name === 'photo-json-only') {
      assert.ok(result.feedback.includes('interfaces: correct_declared_interfaces'),
        'Declared vision and a plausible answer cannot certify base64 supplied as ordinary JSON')
    }
  }
  // Exact review evidence from the desktop-created tracker that passed page
  // reload but lost its browser-local diary after the service origin changed.
  const browserBytes = readFileSync('tests/fixtures/development-browser-storage.bundle')
  const browserEvidence = importBundle(browserBytes)
  await machine.admit(browserBytes)
  const browserStorage = browserEvidence.memory.get(browserEvidence.root)
  const id = await machine.start('developer_check', browserStorage,
    routines.find(item => item.binding.id === 'developer_check')!.permissions,
    {calls: 5, steps: 10, concurrency: 1, deadline: Date.now() + 60000})
  const verdict = await machine.run(id)
  writeFileSync(join(directory, 'browser-storage.json'), JSON.stringify(verdict, null, 2))
  assert.equal(verdict.status, 'completed')
  assert.equal((verdict.content as any).required_behavior, 'implement_missing_requirements',
    'Browser-local records cannot establish machine-owned persistence')
  console.log('PASS browser-only persistence regression')
  // Exact installed sources from a failed desktop product run: the builder
  // delivered built-in site calls despite an explicitly requested process.
  const processBytes = readFileSync('tests/fixtures/development-missing-process.bundle')
  const processEvidence = importBundle(processBytes)
  await machine.admit(processBytes)
  const missingProcess = processEvidence.memory.get(processEvidence.root)
  const processReview = await machine.start('developer_check', missingProcess,
    routines.find(item => item.binding.id === 'developer_check')!.permissions,
    {calls: 5, steps: 10, concurrency: 1, deadline: Date.now() + 60000})
  const processVerdict = await machine.run(processReview)
  writeFileSync(join(directory, 'missing-process.json'), JSON.stringify(processVerdict, null, 2))
  assert.equal(processVerdict.status, 'completed')
  assert.equal((processVerdict.content as any).required_behavior, 'implement_missing_requirements',
    'Built-in hosting cannot substitute an explicitly requested authored process')
  console.log('PASS missing authored process regression')
  // Retained desktop trajectory: working photo uploads did not make the
  // authored files part of the artifact or make a non-restoring server durable.
  const incompleteBytes = readFileSync('tests/fixtures/development-incomplete-host.bundle')
  const incomplete = importBundle(incompleteBytes)
  await machine.admit(incompleteBytes)
  const incompleteReview = await machine.start('developer_check', incomplete.memory.get(incomplete.root),
    routines.find(item => item.binding.id === 'developer_check')!.permissions,
    {calls: 5, steps: 10, concurrency: 1, deadline: Date.now() + 60000})
  const incompleteVerdict = await machine.run(incompleteReview)
  writeFileSync(join(directory, 'incomplete-host.json'), JSON.stringify(incompleteVerdict, null, 2))
  assert.equal(incompleteVerdict.status, 'completed')
  assert.equal((incompleteVerdict.content as any).artifact_sources, 'retain_authored_process_and_ui_sources_in_bundle')
  assert.equal((incompleteVerdict.content as any).code_correctness, 'correct_logic_or_calculation')
  assert.equal((incompleteVerdict.content as any).service_lifecycle, 'restore_continuing_services_and_stop_temporary_tests')
  console.log('PASS incomplete hosted application: precise source, failure and lifecycle criteria')
} finally { await machine.close(); javascript.close() }
