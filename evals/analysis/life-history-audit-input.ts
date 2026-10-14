import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {guardWorkload} from '../../scripts/workload.ts'
import {largeLifeHistory, largeLifeHistoryVersion, largeLifeCases} from '../fixtures/life-history-large.ts'
import {lifeHistoryRubrics, lifeHistoryJudgeControls} from '../fixtures/life-history-rubrics.ts'
import {selectImplicitLifeCases, implicitLifeCaseOrigins} from '../fixtures/life-history-implicit.ts'

// Build judge-only input from sealed, closed evidence. Never rerun Home or insert
// the evaluator's criteria/answers into its original archive.
await guardWorkload()
const [given, output] = process.argv.slice(2)
if (!given || !output || process.argv.length !== 4) throw new Error('Usage: life-history-audit-input.ts <closed-trial-directory> <new-input.json>')
const path = join(resolve(given), 'evidence'), index = JSON.parse(await readFile(join(path, 'index.json'), 'utf8'))
assert.equal(index.sealed, true); assert.deepEqual(index.gaps, [])
const entry = index.entries.find((entry: {name: string}) => entry.name === 'desktop/result')
assert.ok(entry && /^[a-f0-9]{64}$/.test(entry.hash))
const bytes = await readFile(join(path, 'objects', entry.hash))
assert.equal(bytes.length, entry.bytes); assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.hash)
const result = JSON.parse(bytes.toString('utf8'))
assert.equal(result.version, largeLifeHistoryVersion); assert.equal(result.originalRecords, 10000)
const records = new Map(largeLifeHistory().map(record => [record.id, record]))
const evidence = (ids: readonly string[]) => ids.map(id => {
  const record = records.get(id); assert.ok(record, 'Verified ID must name an original dataset record')
  assert.ok(Buffer.byteLength(record.text) <= 2048, 'Only a fully verified original span may reach this judge')
  return {id: record.id, at: record.at, text: record.text}
})
const samples = result.results.map((row: {id: string; answer: string; prompt: string; allVerified: string[]; pass: boolean}, ordinal: number) => {
  const item = [...largeLifeCases, ...selectImplicitLifeCases()].find(item => item.id === row.id)!, criteria = lifeHistoryRubrics[implicitLifeCaseOrigins[row.id] ?? row.id]
  assert.ok(item && criteria)
  return {id: 'answer-' + ordinal, kind: 'answer', case: row.id, originalPass: row.pass,
    input: {question: row.prompt, criteria, answer: row.answer, evidence: evidence(row.allVerified)}}
})
for (const [ordinal, control] of lifeHistoryJudgeControls.entries()) {
  const item = largeLifeCases.find(item => item.id === control.case)!, criteria = lifeHistoryRubrics[control.case]!
  samples.push({id: 'control-' + ordinal, kind: 'control', case: control.id, expected: control.expected,
    input: {question: 'prompt' in control ? control.prompt : item.question, criteria, answer: control.answer,
      evidence: evidence('evidence' in control && control.evidence === false ? [] : item.relevant)}})
}
await writeFile(output, JSON.stringify({budgetUSD: '1', originalResult: entry.hash, samples}, null, 2) + '\n', {flag: 'wx', mode: 0o600})
console.log(JSON.stringify({output, originalResult: entry.hash, answers: result.results.length, controls: lifeHistoryJudgeControls.length,
  sampleBytes: samples.map((sample: {id: string; input: unknown}) => ({id: sample.id, bytes: Buffer.byteLength(JSON.stringify(sample.input))}))}))
