import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {buildComposition} from '../native/build.ts'
import {lifeCases, assessLifeAnswer} from '../evals/fixtures/life-history-cases.ts'
import {lifeHistoryRubrics, lifeHistoryJudgeControls} from '../evals/fixtures/life-history-rubrics.ts'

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
