import {readFile} from 'node:fs/promises'
import {runSessions} from '../sessions.mjs'
import {sourcePassages, citedFindings} from './passages.mjs'

const [file, mode = 'composition', limitArg, concurrency = '4'] = process.argv.slice(2)
if (!file || !['keyword', 'composition', 'single'].includes(mode))
  throw new Error('Usage: node cuad.mjs FILE keyword|composition|single [contracts] [concurrency]')
const {data} = JSON.parse(await readFile(file, 'utf8'))
const limit = limitArg === undefined ? data.length : Number(limitArg)
if (!Number.isSafeInteger(limit) || limit < 1 || limit > data.length) throw new Error('Contract count outside this corpus.')
const question = 'If a party undergoes a change of control (including merger, transfer of substantially all assets or assignment by operation of law), what consent, notice or termination provisions apply specifically to that event?'
const contracts = data.slice(0, limit).map(({paragraphs}, index) => {
  // CUAD v1 provides the whole agreement as one context. Keep the answers out of the subject input.
  if (paragraphs.length !== 1) throw new Error('Expected one full contract per CUAD v1 record.')
  const {context: text, qas} = paragraphs[0]
  const labels = qas.filter(qa => qa.id.toLowerCase().endsWith('__change of control'))
  if (labels.length !== 1) throw new Error('Missing or ambiguous Change Of Control label.')
  return {id: 'contract-' + (index + 1), text, expected: labels[0].answers.length > 0,
    ...(mode === 'single' && {passages: sourcePassages(text)})}
})
const counts = {truePositive: 0, trueNegative: 0, falsePositive: 0, falseNegative: 0, unresolved: 0}
function score(index, found, detail) {
  const {id, expected} = contracts[index]
  if (typeof found !== 'boolean') counts.unresolved++
  else if (expected) counts[found ? 'truePositive' : 'falseNegative']++
  else counts[found ? 'falsePositive' : 'trueNegative']++
  if (detail) console.log(JSON.stringify({id, expected, found, ...detail}))
}

const started = performance.now()
if (mode === 'keyword') {
  contracts.forEach(({text}, index) => score(index, /\bchange\s+of\s+control\b/i.test(text)))
} else {
  const binding = process.env.BERRY_BINDING
  if (!binding) throw new Error('Set BERRY_BINDING to the deployed review or read_clause entry for this mode.')
  await runSessions(contracts.length, Number(concurrency), index => {
    const {id, text, passages} = contracts[index]
    return {binding, input: mode === 'single' ? {passages, question} : {question, documents: [{id, text}]}}
  }, (index, {session, value, error, elapsedMs}) => {
    const row = mode === 'single' ? value : value?.[0]
    const findings = mode === 'single' && row?.findings ? citedFindings(contracts[index].passages, row.findings) : row?.findings
    let found = null
    if (Array.isArray(findings) && (findings.length || row.status !== 'needs_review')) found = findings.length > 0
    score(index, found, {session, elapsedMs, findings, disputed: row?.disputed,
      reason: error ?? row?.reason ?? (findings === null ? 'Unknown passage ID' : undefined)})
  })
}
const positives = contracts.filter(record => record.expected).length
console.log(JSON.stringify({mode, contracts: limit, positives, ...counts,
  precision: counts.truePositive + counts.falsePositive ? counts.truePositive / (counts.truePositive + counts.falsePositive) : null,
  recall: positives ? counts.truePositive / positives : null, elapsedMs: Math.round(performance.now() - started)}))
if (counts.unresolved) process.exitCode = 1
