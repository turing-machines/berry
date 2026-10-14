import {test} from 'node:test'
import assert from 'node:assert/strict'
import {longMemEvalUnits, assessLongMemEvalRetrieval, readLongMemEval, longMemEvalArms} from '../evals/fixtures/longmemeval-retrieval.ts'

const raw = {question_id: 'external-1', question_type: 'knowledge-update', question: 'Where is the next meeting?',
  question_date: '2025/01/02', answer: 'REFERENCE_ANSWER_MUST_STAY_OUT', answer_session_ids: ['new'],
  haystack_session_ids: ['old', 'new'], haystack_dates: ['2024/01/01', '2025/01/01'],
  haystack_sessions: [[{role: 'user', content: 'The meeting is in Rome.'}, {role: 'assistant', content: 'Noted.'}],
    [{role: 'user', content: 'The meeting has moved to Oslo.', has_answer: true}, {role: 'assistant', content: 'Updated.'}]]}

test('external retrieval units cannot observe benchmark answers or gold labels', async () => {
  const item = readLongMemEval([raw])[0]!
  assert.ok(!('answer' in item))
  for (const arm of longMemEvalArms) {
    const units = await longMemEvalUnits(item, arm, AbortSignal.timeout(1000))
    assert.ok(units.every(unit => !unit.text.includes(raw.answer) && !unit.text.includes('has_answer')))
    assert.deepEqual(units.map(unit => unit.text.includes('Oslo')), arm === 'dated-rounds' ? [false, true] : [false, false, true, false])
    const flipped = {...item, answer_session_ids: ['old'], haystack_sessions: item.haystack_sessions.map(turns => turns.map(turn => ({...turn, has_answer: !turn.has_answer})))}
    assert.deepEqual(await longMemEvalUnits(flipped, arm, AbortSignal.timeout(1000)), units, 'Changing evaluator labels cannot change a retrieval input')
  }
})

test('independent recall separates stale evidence, missing evidence and abstention', async () => {
  const item = readLongMemEval([raw])[0]!, units = await longMemEvalUnits(item, 'original-spans', AbortSignal.timeout(1000))
  const stale = assessLongMemEvalRetrieval(item, units, [10, 2, 0, 1], 1)
  assert.equal(stale.sessionRecall, 0); assert.equal(stale.turnRecall, 0)
  const correct = assessLongMemEvalRetrieval(item, units, [1, 2, 10, 3], 1)
  assert.equal(correct.sessionRecall, 1); assert.equal(correct.turnRecall, 1); assert.equal(correct.turnNdcg, 1)
  const unavailable = assessLongMemEvalRetrieval({...item, question_id: 'external-1_abs', answer_session_ids: [],
    haystack_sessions: item.haystack_sessions.map(turns => turns.map(({has_answer, ...turn}) => turn))}, units, [1, 2, 10, 3], 1)
  assert.equal(unavailable.abstention, true); assert.equal(unavailable.turnRecall, null); assert.equal(unavailable.completeTurns, null)
})

test('round expansion retains full Unicode text within the common passage budget', async () => {
  const text = '界'.repeat(2000), item = readLongMemEval([{...raw, haystack_sessions: [raw.haystack_sessions[0],
    [{role: 'user', content: text, has_answer: true}, {role: 'assistant', content: 'Final confirmation.'}]]}])[0]!
  const units = (await longMemEvalUnits(item, 'dated-rounds', AbortSignal.timeout(1000))).filter(unit => unit.session === 'new')
  assert.equal(units.map(unit => unit.text).join(''), '2025/01/01\nuser: ' + text + '\nassistant: Final confirmation.')
  assert.ok(units.every(unit => Buffer.byteLength(unit.text) <= 2048 && unit.text.isWellFormed()))
  const result = assessLongMemEvalRetrieval(item, units, units.map((_, i) => 10 - i))
  assert.ok(result.turnNdcg! <= 1 && result.returnedBytes <= 32768)
})

test('repeated official session IDs remain in the haystack without inflating evidence credit', async () => {
  const item = readLongMemEval([{...raw, haystack_session_ids: [...raw.haystack_session_ids, 'new'],
    haystack_dates: [...raw.haystack_dates, raw.haystack_dates[1]], haystack_sessions: [...raw.haystack_sessions, raw.haystack_sessions[1]]}])[0]!
  const units = await longMemEvalUnits(item, 'original-spans', AbortSignal.timeout(1000))
  assert.equal(units.length, 6)
  const result = assessLongMemEvalRetrieval(item, units, [0, 0, 8, 0, 9, 0])
  assert.equal(result.repeatedSessionIds, 1); assert.equal(result.turnRecall, 1); assert.equal(result.turnNdcg, 1)
})

test('an equal byte budget cannot credit evidence that falls beyond its ranked prefix', async () => {
  const item = readLongMemEval([raw])[0]!, units = await longMemEvalUnits(item, 'dated-rounds', AbortSignal.timeout(1000))
  const scores = [10, 9], firstBytes = units[0]!.endByte - units[0]!.startByte
  const limited = assessLongMemEvalRetrieval(item, units, scores, 16, firstBytes)
  assert.equal(limited.turnRecall, 0); assert.equal(limited.hits.length, 1); assert.equal(limited.returnedBytes, firstBytes)
  const expanded = assessLongMemEvalRetrieval(item, units, scores)
  assert.equal(expanded.turnRecall, 1)
})
