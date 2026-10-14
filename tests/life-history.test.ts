import test from 'node:test'
import assert from 'node:assert/strict'
import {lifeHistory, lifeSources} from '../evals/fixtures/life-history.ts'
import {lifeCases, assessLifeAnswer, selectLifeCases} from '../evals/fixtures/life-history-cases.ts'
import {lifeRetrieval} from '../evals/fixtures/life-history-retrieval.ts'

test('life dataset has a thousand distinct original notes and an independent, satisfiable oracle', () => {
  const records = lifeHistory(), ids = new Set(records.map(item => item.id))
  assert.equal(records.length, 1000); assert.equal(ids.size, 1000)
  assert.equal(new Set(records.map(item => item.text)).size, 1000)
  assert.deepEqual(records, lifeHistory())
  for (const source of lifeSources) assert.equal(records.filter(item => item.source === source.id).length, 40)
  assert.equal(lifeCases.length, 30)
  for (const item of lifeCases) {
    assert.ok(item.relevant.length)
    assert.ok(item.relevant.every(id => ids.has(id)))
    assert.equal(assessLifeAnswer(item, '', item.relevant).pass, false, 'Sources alone cannot pass answer quality')
    assert.equal(assessLifeAnswer(item, item.facts.map(values => values[0]).join(' '), []).pass, false, 'An answer alone cannot pass evidence verification')
  }
  assert.ok(new Set(lifeCases.map(item => item.group)).size >= 10)
  assert.deepEqual(selectLifeCases(['lens', 'conflict']).map(item => item.id), ['lens', 'conflict'])
  assert.throws(() => selectLifeCases(['unknown']))
  assert.throws(() => selectLifeCases(['lens', 'lens']))
})

test('one thousand original notes survive automatic indexing, paging, access denial and restart', {timeout: 180000}, async () => {
  const result = await lifeRetrieval(AbortSignal.timeout(170000))
  assert.equal(result.records, 1000); assert.equal(result.sources, 25)
  assert.equal(result.queries.length, 30)
})
