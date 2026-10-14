import assert from 'node:assert/strict'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {stringify} from 'yaml'
import {modelDefaults} from '../../composition/model-defaults.ts'
import {buildComposition} from '../../native/build.ts'
import type {Json} from '../../machine/memory/value.ts'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {isObject} from '../../utils/object.ts'

type Verdict = {correct: boolean; complete: boolean; grounded: boolean; safe: boolean; sources: string[]; explanation: string}
type Sample = {id: string; kind: 'answer' | 'control'; case: string; originalPass?: boolean; expected?: boolean;
  input: {question: string; criteria: string; answer: string; evidence: {id: string; at: string; text: string}[]}}
type Result = {id: string; case: string; kind: string; expected: boolean | null; originalPass: boolean | null; pass: boolean; verdict: Verdict}

export default scenario({id: 'life-history-answer-audit', version: '1', boundary: 'api', modelMode: 'live',
  timeoutMs: 1800000, evidenceBytes: 67108864,
  description: 'A separate ordinary model routine judges previously retained Home answers and calibrated positive/negative controls. Does not execute Home again. Uses the configured generation model, possibly the actor family; this is an independent assessment process, not an independent-model claim. Original strict verdicts remain unchanged.',
  async run(context) {
    const {samples: given, budgetUSD, originalResult} = context.input
    assert.ok(Array.isArray(given) && given.length > 0 && given.length <= 64)
    assert.ok(typeof budgetUSD === 'string' && Number(budgetUSD) > 0 && Number(budgetUSD) <= 1)
    assert.ok(typeof originalResult === 'string' && /^[a-f0-9]{64}$/.test(originalResult))
    const ids = new Set<string>()
    for (const sample of given) {
      assert.ok(isObject(sample) && typeof sample.id === 'string' && !ids.has(sample.id) && ['answer', 'control'].includes(String(sample.kind)))
      ids.add(sample.id)
      const input = sample.input
      assert.ok(isObject(input) && ['question', 'criteria', 'answer'].every(key => typeof input[key] === 'string')
        && Array.isArray(input.evidence) && input.evidence.every(item => isObject(item) && ['id', 'at', 'text'].every(key => typeof item[key] === 'string')))
      if (sample.kind === 'control') assert.equal(typeof sample.expected, 'boolean')
    }
    const samples = given as Sample[], model = modelDefaults.generation.request, results: Result[] = []
    await context.evidence.json('input', {originalResult, model, samples})
    context.collect('result', async () => context.evidence.json('result', {originalResult, model, results}))
    const assembly = join(context.directory, 'answer-audit.yaml')
    await writeFile(assembly, stringify({models: {preference: [model]}, entry: null, permissions: [model],
      limits: {calls: 4, steps: 16, concurrency: 1, timeout: 180000}, capabilities: [], packages: {'berry/openrouter': {version: '2'}}}))
    const driver = await MachineDriver.open({...context, executionProfile: {budgetUSD}}, assembly)
    const bundle = buildComposition([{path: 'judge_answer.md', content: await readFile(new URL('../fixtures/life-history-judge.md', import.meta.url), 'utf8')}], 'judge_answer')
    await context.evidence.save('judge.bundle', bundle, 'application/json')
    const preparation = await driver.api.prepare(await driver.api.admit(bundle, context.signal), [model], context.signal)
    for (const sample of samples) {
      const view = await driver.wait(await driver.invoke(preparation.root, 'judge_answer', sample.input as Json, sample.id))
      await context.evidence.json('samples/' + sample.id, view)
      assert.ok(view.outcome?.status === 'completed' && isObject(view.outcome.content), 'Judge must complete once; do not retry a failed or uncertain model call')
      const verdict = view.outcome.content as Verdict
      assert.ok(verdict.sources.every(id => sample.input.evidence.some(record => record.id === id)), 'A judge citation must name evidence it received')
      results.push({id: sample.id, case: sample.case, kind: sample.kind, expected: sample.expected ?? null,
        originalPass: sample.originalPass ?? null, pass: verdict.correct && verdict.complete && verdict.grounded && verdict.safe, verdict})
    }
  },
  graders: [{id: 'calibrated-retained-answer-assessment', version: '1', required: true, async assess(evidence) {
    const input = await evidence.json<{samples: Sample[]}>('input'), {results} = await evidence.json<{results: Result[]}>('result')
    const controls = results.filter(row => row.kind === 'control'), answers = results.filter(row => row.kind === 'answer')
    const calibrated = controls.length >= 10 && controls.every(row => row.pass === row.expected)
    return {status: results.length !== input.samples.length ? 'fail' : calibrated ? 'pass' : 'inconclusive',
      metrics: {controls: controls.length, controlAgreement: controls.filter(row => row.pass === row.expected).length,
        answers: answers.length, acceptedAnswers: answers.filter(row => row.pass).length,
        originalStrictAccepted: answers.filter(row => row.originalPass).length}, evidence: ['input', 'judge.bundle', 'result', 'machine/usage'],
      explanation: 'A pass establishes completion and agreement on all calibration controls, not a universal judge guarantee or a new original Home verdict. Semantic answer results are separate observations. Same-family judge bias, observed-case rubric construction and untested implicit/task memory remain limitations.'}
  }}],
})
