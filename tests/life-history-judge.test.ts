import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {buildComposition} from '../native/build.ts'
import {lifeCases, assessLifeAnswer} from '../evals/fixtures/life-history-cases.ts'
import {lifeHistoryRubrics, lifeHistoryJudgeControls} from '../evals/fixtures/life-history-rubrics.ts'
import {selectImplicitLifeCases, implicitLifeCaseOrigins} from '../evals/fixtures/life-history-implicit.ts'
import {lifeHistoryEvidence} from '../evals/fixtures/life-history-evidence.ts'

test('evidence credits wrapper and direct calls only for exact original source positions and text', () => {
  const source = {history: {execution: 'original'}, position: 2}, hit = {metadata: {source}, text: 'Original note'}
  const outcome = {status: 'completed', content: {hits: [hit]}}
  const locate = (execution: string, position: number, text: string) =>
    execution === 'original' && position === 2 && text === 'Original note' ? 'note' : undefined
  for (const call of [{name: 'search_history', outcome},
    {name: 'machine.history.search', outcome}])
    assert.deepEqual(lifeHistoryEvidence([call], locate), {verified: ['note'], retrieved: ['note']})
  for (const call of [{name: 'unrelated', outcome}, {name: 'search_history', outcome: {...outcome, status: 'failed'}},
    {name: 'machine.history.search', outcome: {status: 'completed', content: {isError: true, ...outcome.content}}},
    {name: 'search_history', outcome: {status: 'completed', content: {hits: [{...hit, text: 'Changed note'}]}}},
    {name: 'search_history', outcome: {status: 'completed', content: {hits: [{...hit, metadata: {source: {...source, position: 3}}}]}}}])
    assert.deepEqual(lifeHistoryEvidence([call], locate), {verified: [], retrieved: []})
})

test('semantic audit covers every core question and has discriminating positive/negative controls', async () => {
  assert.deepEqual(Object.keys(lifeHistoryRubrics).sort(), lifeCases.map(item => item.id).sort())
  assert.ok(lifeHistoryJudgeControls.some(control => control.expected) && lifeHistoryJudgeControls.some(control => !control.expected))
  for (const id of ['training-frequency', 'lens-swapped-roles', 'newsletter-reversed-approval']) {
    const control = lifeHistoryJudgeControls.find(control => control.id === id)!, item = lifeCases.find(item => item.id === control.case)!
    assert.equal(control.expected, false)
    assert.equal(assessLifeAnswer(item, control.answer, item.relevant).pass, true,
      'This deliberately wrong control must expose a real weakness in the original phrase rubric')
  }
  assert.ok(buildComposition([{path: 'judge_answer.md', content: await readFile(new URL('../evals/fixtures/life-history-judge.md', import.meta.url), 'utf8')}], 'judge_answer').byteLength > 0)
})

test('implicit memory cases make ordinary requests without asking Home to retrieve its archive', () => {
  const cases = selectImplicitLifeCases()
  assert.equal(cases.length, 3)
  for (const item of cases) {
    assert.ok(!/saved|history|original notes|memory|recall|remember/i.test(item.question))
    assert.ok(lifeHistoryRubrics[implicitLifeCaseOrigins[item.id]!])
    assert.ok(item.relevant.length > 0)
  }
  assert.throws(() => selectImplicitLifeCases(['release']))
  assert.throws(() => selectImplicitLifeCases([cases[0]!.id, cases[0]!.id]))
})
