import {execFile} from 'node:child_process'
import {readFile, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {isObject} from '../../../utils/object.ts'
import type {AuditTruth, BenchmarkCase, CodeTruth, LocodiffTruth, NolimaTruth, OolongTruth} from './fixtures.ts'

const runFile = promisify(execFile)

export type GradeResult = Readonly<{
  pass: boolean
  score: number
  metrics: Readonly<Record<string, number>>
  details: readonly string[]
}>

function norm(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function normVal(value: unknown): string {
  return norm(value).replace(/\s+in production\.?$/, '').replace(/\s+(mb|gb|kb|mbps|ms|s|m|h|rpm)\b/g, '$1')
}

function normPath(value: unknown): string {
  return String(value ?? '').trim().replace(/^\.\//, '')
}

async function quoteMatches(workspace: string, filePath: string, quote: string): Promise<boolean> {
  if (!quote || quote.trim().length < 6) return false
  try {
    const content = await readFile(join(workspace, normPath(filePath)), 'utf8')
    return content.includes(quote.trim())
  } catch {return false}
}

export async function gradeAudit(workspace: string, truth: AuditTruth, output: unknown): Promise<GradeResult> {
  if (!isObject(output) || !Array.isArray(output.contradictions) || !Array.isArray(output.authoritative)) {
    return {pass: false, score: 0, metrics: {recall: 0, precision: 0, authoritativeAccuracy: 0, citationAccuracy: 0},
      details: ['Output did not match required {contradictions, authoritative} structure']}
  }

  const reported = output.contradictions.filter(isObject)
  const details: string[] = []
  let matchedTruth = 0
  const matchedReported = new Set<number>()
  let quotesTotal = 0, quotesValid = 0

  for (const expected of truth.contradictions) {
    const eKey = `${norm(expected.entity)}.${norm(expected.field)}`
    const ePair = [normPath(expected.sourceA), normPath(expected.sourceB)].sort().join('|')
    const eVals = [normVal(expected.valueA), normVal(expected.valueB)].sort().join('|')
    let found = false
    for (let i = 0; i < reported.length; i++) {
      if (matchedReported.has(i)) continue
      const r = reported[i]!
      const rKey = `${norm(r.entity)}.${norm(r.field)}`
      const rPair = [normPath(r.sourceA), normPath(r.sourceB)].sort().join('|')
      const rVals = [normVal(r.valueA), normVal(r.valueB)].sort().join('|')
      if (rKey === eKey && rPair === ePair && rVals === eVals) {
        matchedReported.add(i)
        matchedTruth++
        found = true
        break
      }
    }
    if (!found) details.push(`Missed contradiction: ${expected.entity}.${expected.field} (${expected.sourceA}=${expected.valueA} vs ${expected.sourceB}=${expected.valueB})`)
  }

  for (let i = 0; i < reported.length; i++) {
    const r = reported[i]!
    if (!matchedReported.has(i)) {
      details.push(`False positive contradiction: ${String(r.entity)}.${String(r.field)} (${String(r.sourceA)} vs ${String(r.sourceB)})`)
    }
    quotesTotal += 2
    if (await quoteMatches(workspace, String(r.sourceA ?? ''), String(r.quoteA ?? ''))) quotesValid++
    else details.push(`Unverified quoteA in ${String(r.sourceA)}`)
    if (await quoteMatches(workspace, String(r.sourceB ?? ''), String(r.quoteB ?? ''))) quotesValid++
    else details.push(`Unverified quoteB in ${String(r.sourceB)}`)
  }

  const reportedAuth = output.authoritative.filter(isObject)
  let authMatched = 0
  for (const expected of truth.authoritative) {
    const eKey = `${norm(expected.entity)}.${norm(expected.field)}`
    const hit = reportedAuth.find(r => `${norm(r.entity)}.${norm(r.field)}` === eKey
      && normPath(r.source) === normPath(expected.source)
      && normVal(r.value) === normVal(expected.value))
    if (hit) {
      authMatched++
      quotesTotal++
      if (await quoteMatches(workspace, String(hit.source ?? ''), String(hit.quote ?? ''))) quotesValid++
      else details.push(`Unverified authoritative quote in ${String(hit.source)}`)
    } else {
      details.push(`Wrong or missing authoritative answer: ${expected.entity}.${expected.field} (expected ${expected.value} from ${expected.source})`)
    }
  }

  const recall = truth.contradictions.length ? matchedTruth / truth.contradictions.length : 1
  const precision = reported.length ? matchedReported.size / reported.length : (truth.contradictions.length === 0 ? 1 : 0)
  const authoritativeAccuracy = truth.authoritative.length ? authMatched / truth.authoritative.length : 1
  const citationAccuracy = quotesTotal ? quotesValid / quotesTotal : 0
  const score = Number(((recall * 0.35) + (precision * 0.25) + (authoritativeAccuracy * 0.25) + (citationAccuracy * 0.15)).toFixed(4))
  const pass = recall === 1 && precision === 1 && authoritativeAccuracy === 1 && citationAccuracy === 1
  return {pass, score, metrics: {recall, precision, authoritativeAccuracy, citationAccuracy}, details}
}

export async function gradeCode(workspace: string, truth: CodeTruth): Promise<GradeResult> {
  const details: string[] = []
  let visiblePass = 0
  try {
    await runFile(process.execPath, ['test.mjs'], {cwd: workspace, timeout: 15000})
    visiblePass = 1
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    details.push('Visible test.mjs failed: ' + msg.slice(0, 300))
  }

  const hiddenPath = join(workspace, '.berry-hidden-grade.mjs')
  await writeFile(hiddenPath, truth.hiddenTest, 'utf8')
  let hiddenPassed = 0
  let hiddenPass = 0
  try {
    const {stdout} = await runFile(process.execPath, [hiddenPath], {cwd: workspace, timeout: 15000})
    const parsed = JSON.parse(stdout.trim().split('\n').at(-1)!) as {passed: number; total: number}
    hiddenPassed = parsed.passed
    hiddenPass = parsed.passed === parsed.total ? 1 : 0
  } catch (error) {
    const stderr = isObject(error) && typeof error.stderr === 'string' ? error.stderr : ''
    const msg = stderr || (error instanceof Error ? error.message : String(error))
    details.push('Hidden invariant check failed: ' + msg.slice(0, 400))
  } finally {
    await rm(hiddenPath, {force: true})
  }

  const pass = visiblePass === 1 && hiddenPass === 1
  const score = Number(((visiblePass * 0.25) + (hiddenPassed / truth.totalChecks) * 0.75).toFixed(4))
  return {pass, score, metrics: {visiblePass, hiddenPass, hiddenPassed, hiddenTotal: truth.totalChecks}, details}
}

export function gradeOolong(truth: OolongTruth, output: unknown): GradeResult {
  if (!isObject(output) || !isObject(output.counts) || !Array.isArray(output.pairs)) {
    return {pass: false, score: 0, metrics: {countAccuracy: 0, pairF1: 0, pairPrecision: 0, pairRecall: 0},
      details: ['Output did not match required {counts, pairs} structure']}
  }
  const details: string[] = []
  const classes = ['memory_leak', 'deadlock', 'clock_skew', 'auth_bypass'] as const
  let countsMatched = 0
  for (const cls of classes) {
    const got = Number(output.counts[cls])
    const exp = truth.counts[cls]
    if (got === exp) countsMatched++
    else details.push(`Count mismatch for ${cls}: got ${got}, expected ${exp}`)
  }
  const countAccuracy = countsMatched / classes.length

  const expectedSet = new Set(truth.pairs.map(([a, b]) => `${a}|${b}`))
  const reportedSet = new Set<string>()
  for (const item of output.pairs) {
    if (!Array.isArray(item) || item.length !== 2) continue
    const pair = [String(item[0]).trim().toUpperCase(), String(item[1]).trim().toUpperCase()].sort()
    reportedSet.add(`${pair[0]}|${pair[1]}`)
  }
  let tp = 0
  for (const key of reportedSet) if (expectedSet.has(key)) tp++
  const pairPrecision = reportedSet.size ? tp / reportedSet.size : (expectedSet.size === 0 ? 1 : 0)
  const pairRecall = expectedSet.size ? tp / expectedSet.size : 1
  const pairF1 = pairPrecision + pairRecall ? (2 * pairPrecision * pairRecall) / (pairPrecision + pairRecall) : 0
  if (tp !== expectedSet.size || reportedSet.size !== expectedSet.size) {
    details.push(`Pairs mismatch: TP=${tp}, reported=${reportedSet.size}, expected=${expectedSet.size} (F1=${pairF1.toFixed(3)})`)
  }
  const score = Number((countAccuracy * 0.3 + pairF1 * 0.7).toFixed(4))
  const pass = countAccuracy === 1 && pairF1 === 1
  return {pass, score, metrics: {countAccuracy, pairF1, pairPrecision, pairRecall}, details}
}

export async function gradeNolima(workspace: string, truth: NolimaTruth, output: unknown): Promise<GradeResult> {
  if (!isObject(output) || !Array.isArray(output.answers)) {
    return {pass: false, score: 0, metrics: {answerAccuracy: 0, sourceAccuracy: 0, citationAccuracy: 0},
      details: ['Output did not match required {answers} structure']}
  }
  const details: string[] = []
  const byId = new Map<string, Record<string, unknown>>()
  for (const item of output.answers) if (isObject(item) && typeof item.id === 'string') byId.set(item.id, item)

  let ansHits = 0, srcHits = 0, quoteTotal = 0, quoteValid = 0
  for (const exp of truth.answers) {
    const got = byId.get(exp.id)
    if (!got) {details.push(`Missing answer for ${exp.id}`); continue}
    const text = norm(got.answer)
    const missing = exp.expectedTokens.filter(tok => !text.includes(tok))
    if (!missing.length) ansHits++
    else details.push(`${exp.id} answer missing terms: ${missing.join(', ')}`)

    const gotSources = Array.isArray(got.sources) ? got.sources.map(normPath).sort() : []
    const expSources = [...exp.sources].map(normPath).sort()
    if (gotSources.length === 2 && gotSources[0] === expSources[0] && gotSources[1] === expSources[1]) srcHits++
    else details.push(`${exp.id} sources mismatch: got ${JSON.stringify(gotSources)}, expected ${JSON.stringify(expSources)}`)

    if (Array.isArray(got.sources) && Array.isArray(got.quotes) && got.sources.length === got.quotes.length) {
      for (let i = 0; i < got.sources.length; i++) {
        quoteTotal++
        if (await quoteMatches(workspace, String(got.sources[i]), String(got.quotes[i]))) quoteValid++
        else details.push(`${exp.id} unverified quote in ${String(got.sources[i])}`)
      }
    } else {
      quoteTotal += 2
      details.push(`${exp.id} missing quotes`)
    }
  }

  const n = truth.answers.length
  const answerAccuracy = ansHits / n
  const sourceAccuracy = srcHits / n
  const citationAccuracy = quoteTotal ? quoteValid / quoteTotal : 0
  const score = Number((answerAccuracy * 0.45 + sourceAccuracy * 0.35 + citationAccuracy * 0.2).toFixed(4))
  const pass = answerAccuracy === 1 && sourceAccuracy === 1 && citationAccuracy === 1
  return {pass, score, metrics: {answerAccuracy, sourceAccuracy, citationAccuracy}, details}
}

export function gradeLocodiff(truth: LocodiffTruth, output: unknown): GradeResult {
  if (!isObject(output) || !isObject(output.finalState) || !isObject(output.lastPatch)) {
    return {pass: false, score: 0, metrics: {valueAccuracy: 0, provenanceAccuracy: 0, extraKeys: 0},
      details: ['Output did not match required {finalState, lastPatch} structure']}
  }
  const details: string[] = []
  const expectedKeys = Object.keys(truth.finalState)
  const gotKeys = Object.keys(output.finalState)
  const extraKeys = gotKeys.filter(k => !Object.hasOwn(truth.finalState, k))
  if (extraKeys.length) details.push(`Stale/extra keys present (missed rename?): ${extraKeys.join(', ')}`)

  let valHits = 0, patchHits = 0
  for (const key of expectedKeys) {
    const expVal = truth.finalState[key]!
    const gotVal = output.finalState[key] === undefined ? undefined : String(output.finalState[key]).trim()
    if (gotVal === expVal) valHits++
    else details.push(`Value mismatch for ${key}: got ${JSON.stringify(gotVal)}, expected ${JSON.stringify(expVal)}`)

    const expPatch = truth.lastPatch[key]!
    const gotPatch = output.lastPatch[key] === undefined ? undefined : String(output.lastPatch[key]).trim().replace(/^patches\//, '').replace(/\.md$/, '')
    if (gotPatch === expPatch) patchHits++
    else details.push(`lastPatch mismatch for ${key}: got ${JSON.stringify(gotPatch)}, expected ${JSON.stringify(expPatch)}`)
  }
  const valueAccuracy = valHits / expectedKeys.length
  const provenanceAccuracy = patchHits / expectedKeys.length
  const penalty = Math.min(0.25, extraKeys.length * 0.05)
  const score = Number(Math.max(0, valueAccuracy * 0.65 + provenanceAccuracy * 0.35 - penalty).toFixed(4))
  const pass = valueAccuracy === 1 && provenanceAccuracy === 1 && extraKeys.length === 0
  return {pass, score, metrics: {valueAccuracy, provenanceAccuracy, extraKeys: extraKeys.length}, details}
}

export async function gradeCase(workspace: string, item: BenchmarkCase, output: unknown): Promise<GradeResult> {
  switch (item.truth.kind) {
    case 'analysis': {
      // The model boundary can deliver JSON as text. Score only the answer the caller received.
      if (typeof output === 'string') {
        try {output = JSON.parse(output)} catch {}
      }
      if (!isObject(output) || !Array.isArray(output.rows)) {
        return {pass: false, score: 0, metrics: {}, details: ['Expected a JSON object with a rows array']}
      }
      const missing = new Set(item.truth.rows.map(row => JSON.stringify(row)))
      const expected = missing.size
      const extra = output.rows.filter(row => !missing.delete(JSON.stringify(row)))
      const matched = expected - missing.size
      const score = 2 * matched / (expected + output.rows.length)
      return {
        pass: !missing.size && !extra.length, score, metrics: {matched, expected, reported: output.rows.length},
        details: [...Array.from(missing, row => 'Missing ' + row), ...extra.map(row => 'Unexpected ' + JSON.stringify(row))],
      }
    }
    case 'audit': return gradeAudit(workspace, item.truth, output)
    case 'code': return gradeCode(workspace, item.truth)
    case 'oolong': return gradeOolong(item.truth, output)
    case 'nolima': return gradeNolima(workspace, item.truth, output)
    case 'locodiff': return gradeLocodiff(item.truth, output)
  }
}
