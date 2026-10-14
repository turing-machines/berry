import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {guardWorkload} from '../../scripts/workload.ts'
import {readLongMemEval, longMemEvalSource, longMemEvalArms, assessLongMemEvalRetrieval, type longMemEvalRetrieval} from '../fixtures/longmemeval-retrieval.ts'

// Reassess already retained rankings, without another retrieval or model call.
// Preserve the original verdict; output is a separate, exclusively created receipt.
await guardWorkload()
const [given, output] = process.argv.slice(2)
if (!given || !output || process.argv.length !== 4) throw new Error('Usage: longmemeval.ts <closed-trial-directory> <new-receipt.json>')
const trial = resolve(given), evidence = join(trial, 'evidence')
const index = JSON.parse(await readFile(join(evidence, 'index.json'), 'utf8'))
assert.equal(index.sealed, true); assert.deepEqual(index.gaps, [])
const entry = index.entries.find((entry: {name: string}) => entry.name === 'result')
assert.ok(entry && /^[a-f0-9]{64}$/.test(entry.hash))
const bytes = await readFile(join(evidence, 'objects', entry.hash))
assert.equal(bytes.length, entry.bytes); assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.hash)
const result = JSON.parse(bytes.toString('utf8')) as Awaited<ReturnType<typeof longMemEvalRetrieval>>
assert.equal(result.source.sha256, longMemEvalSource.sha256); assert.equal(result.results.length, 1500)
const datasetPath = join(trial, longMemEvalSource.file), hash = createHash('sha256')
let datasetBytes = 0
for await (const chunk of createReadStream(datasetPath)) {hash.update(chunk); datasetBytes += chunk.length}
assert.equal(datasetBytes, longMemEvalSource.bytes); assert.equal(hash.digest('hex'), longMemEvalSource.sha256)
const dataset = new Map(readLongMemEval(JSON.parse(await readFile(datasetPath, 'utf8'))).map(item => [item.question_id, item]))
const summaries = []
for (const byteBudget of [8192, 16384, 32768]) for (const arm of longMemEvalArms) {
  const rows = result.results.filter(row => row.arm === arm && !row.abstention).map(row => {
    const item = dataset.get(row.id)!
    const assessment = assessLongMemEvalRetrieval(item, row.hits, row.hits.map(hit => hit.score), 16, byteBudget)
    if (byteBudget === 32768) {
      assert.equal(assessment.turnRecall, row.turnRecall); assert.equal(assessment.sessionRecall, row.sessionRecall)
      assert.equal(assessment.turnNdcg, row.turnNdcg); assert.equal(assessment.returnedBytes, row.returnedBytes)
    }
    return assessment
  })
  const groups = ['all', ...new Set(rows.map(row => row.group))].map(group => {
    const selected = group === 'all' ? rows : rows.filter(row => row.group === group)
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
    return {group, questions: selected.length, sessionRecall: mean(selected.map(row => row.sessionRecall!)),
      turnRecall: mean(selected.map(row => row.turnRecall!)), turnNdcg: mean(selected.map(row => row.turnNdcg!)),
      completeTurns: selected.filter(row => row.completeTurns).length, meanReturnedBytes: mean(selected.map(row => row.returnedBytes))}
  })
  summaries.push({arm, byteBudget, groups})
}
const receipt = {type: 'longmemeval-budget-reassessment', at: new Date().toISOString(), originalResult: entry.hash,
  dataset: longMemEvalSource, queries: 500, answerable: 470, abstention: 30,
  scope: 'Retained top-sixteen ranking prefixes only, stopped before the first span exceeding each byte allowance. No model calls or reranking. Different arms may return fewer bytes than their common cap. UTF-8 bytes are not model tokens.', summaries}
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', {flag: 'wx', mode: 0o600})
console.log(JSON.stringify({output, originalResult: receipt.originalResult, summaries: summaries.map(row => ({...row, groups: row.groups.filter(group => group.group === 'all')}))}))
