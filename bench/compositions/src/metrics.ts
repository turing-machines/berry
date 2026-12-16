import {openrouter} from '../../../adapters/models/openrouter/provider.ts'
import {readModelCatalog} from '../../../host/model-catalog.ts'
import {isObject} from '../../../utils/object.ts'
import type {Track} from './fixtures.ts'
import type {GradeResult} from './grade.ts'

export type Arm = 'baseline' | 'composition'

export type TrialUsage = Readonly<{
  requests: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  peakContextTokens: number
  costUsd: number
}>

export type TrialRecord = Readonly<{
  caseId: string
  track: Track
  arm: Arm
  repetition: number
  model: string
  sessionId: string
  status: string
  elapsedMs: number
  calls: number
  usage: TrialUsage
  verificationCaught: number
  grade: GradeResult
  error?: string
}>

type Rates = Readonly<{inputPerMillion: number; cachedPerMillion: number; outputPerMillion: number}>

export function modelRates(modelId: string): Rates {
  const {entries, preference} = readModelCatalog(openrouter.catalog)
  for (const key of preference) {
    const row = entries.get(key)
    if (!row || row.id !== modelId || row.operation !== 'generation' || !Array.isArray(row.pricing)) continue
    let input = 0, cached = 0, output = 0
    for (const item of row.pricing) {
      if (!isObject(item) || typeof item.quantity !== 'string' || typeof item.amount !== 'string') continue
      const amount = Number(item.amount)
      if (!Number.isFinite(amount)) continue
      if (item.quantity === 'input_tokens') input = amount
      else if (item.quantity === 'input_cache_read') cached = amount
      else if (item.quantity === 'output_tokens') output = amount
    }
    return {inputPerMillion: input, cachedPerMillion: cached || input, outputPerMillion: output}
  }
  return {inputPerMillion: 0, cachedPerMillion: 0, outputPerMillion: 0}
}

export function computeCostUsd(usage: Pick<TrialUsage, 'inputTokens' | 'cachedTokens' | 'outputTokens'>, rates: Rates): number {
  const uncached = Math.max(0, usage.inputTokens - usage.cachedTokens)
  const usd = (uncached * rates.inputPerMillion + usage.cachedTokens * rates.cachedPerMillion + usage.outputTokens * rates.outputPerMillion) / 1_000_000
  return Number(usd.toFixed(6))
}

function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
  return Math.round(sorted[idx]!)
}

export type ArmSummary = Readonly<{
  arm: Arm
  trials: number
  passed: number
  passAt1: number
  casesAllPassed: number
  totalCases: number
  passAllK: number
  meanScore: number
  totalCostUsd: number
  costPerSolvedUsd: number | null
  meanPeakContextTokens: number
  maxPeakContextTokens: number
  medianLatencyMs: number
  p95LatencyMs: number
  verificationCatchRate: number
}>

export function summarizeArm(trials: readonly TrialRecord[], arm: Arm): ArmSummary {
  const rows = trials.filter(t => t.arm === arm)
  const byCase = new Map<string, TrialRecord[]>()
  for (const row of rows) {
    let list = byCase.get(row.caseId)
    if (!list) {list = []; byCase.set(row.caseId, list)}
    list.push(row)
  }
  const passed = rows.filter(r => r.grade.pass).length
  let casesAllPassed = 0
  for (const group of byCase.values()) if (group.length > 0 && group.every(r => r.grade.pass)) casesAllPassed++
  const totalCostUsd = Number(rows.reduce((sum, r) => sum + r.usage.costUsd, 0).toFixed(6))
  const peaks = rows.map(r => r.usage.peakContextTokens)
  const latencies = rows.map(r => r.elapsedMs)
  const caughtRuns = rows.filter(r => r.verificationCaught > 0).length
  return {
    arm,
    trials: rows.length,
    passed,
    passAt1: rows.length ? Number((passed / rows.length).toFixed(4)) : 0,
    casesAllPassed,
    totalCases: byCase.size,
    passAllK: byCase.size ? Number((casesAllPassed / byCase.size).toFixed(4)) : 0,
    meanScore: rows.length ? Number((rows.reduce((s, r) => s + r.grade.score, 0) / rows.length).toFixed(4)) : 0,
    totalCostUsd,
    costPerSolvedUsd: passed ? Number((totalCostUsd / passed).toFixed(6)) : null,
    meanPeakContextTokens: peaks.length ? Math.round(peaks.reduce((s, v) => s + v, 0) / peaks.length) : 0,
    maxPeakContextTokens: peaks.length ? Math.max(...peaks) : 0,
    medianLatencyMs: percentile(latencies, 0.5),
    p95LatencyMs: percentile(latencies, 0.95),
    verificationCatchRate: rows.length ? Number((caughtRuns / rows.length).toFixed(4)) : 0,
  }
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`
const usd = (v: number | null) => v === null ? '—' : `$${v.toFixed(4)}`
const tok = (v: number) => v >= 1000 ? `${(v / 1000).toFixed(1)}K` : String(v)
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`

export function formatMarkdownReport(model: string, repetitions: number, trials: readonly TrialRecord[]): string {
  const arms = [...new Set(trials.map(t => t.arm))] as Arm[]
  const tracks = [...new Set(trials.map(t => t.track))] as Track[]
  const caseIds = [...new Set(trials.map(t => t.caseId))]
  const lines = [
    '# Berry Compositions Benchmark Report',
    '',
    `- **Model:** \`${model}\``,
    `- **Repetitions per case:** ${repetitions}`,
    `- **Total trials:** ${trials.length}`,
    '',
    '## Overall Summary',
    '',
    '| Arm | Pass@1 | Pass^k | Mean Score | Peak Context (avg / max) | Cost / Solved | Total Cost | Latency p50 / p95 | Verifier Catch Rate |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const arm of arms) {
    const s = summarizeArm(trials, arm)
    lines.push(`| ${arm} | ${pct(s.passAt1)} (${s.passed}/${s.trials}) | ${pct(s.passAllK)} (${s.casesAllPassed}/${s.totalCases}) | ${s.meanScore.toFixed(3)} | ${tok(s.meanPeakContextTokens)} / ${tok(s.maxPeakContextTokens)} | ${usd(s.costPerSolvedUsd)} | ${usd(s.totalCostUsd)} | ${sec(s.medianLatencyMs)} / ${sec(s.p95LatencyMs)} | ${pct(s.verificationCatchRate)} |`)
  }
  lines.push('', '## By Track', '')
  for (const track of tracks) {
    lines.push(`### Track: \`${track}\``, '', '| Arm | Pass@1 | Pass^k | Mean Score | Peak Context (avg) | Cost / Solved | Latency p50 |', '| --- | --- | --- | --- | --- | --- | --- |')
    const sub = trials.filter(t => t.track === track)
    for (const arm of arms) {
      const s = summarizeArm(sub, arm)
      lines.push(`| ${arm} | ${pct(s.passAt1)} (${s.passed}/${s.trials}) | ${pct(s.passAllK)} (${s.casesAllPassed}/${s.totalCases}) | ${s.meanScore.toFixed(3)} | ${tok(s.meanPeakContextTokens)} | ${usd(s.costPerSolvedUsd)} | ${sec(s.medianLatencyMs)} |`)
    }
    lines.push('')
  }
  lines.push('## By Case', '', '| Case | Track | Arm | Pass | Mean Score | Peak Context | Cost | Latency p50 | Caught |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const id of caseIds) {
    for (const arm of arms) {
      const group = trials.filter(t => t.caseId === id && t.arm === arm)
      if (!group.length) continue
      const s = summarizeArm(group, arm)
      const caught = group.reduce((acc, r) => acc + r.verificationCaught, 0)
      lines.push(`| ${id} | ${group[0]!.track} | ${arm} | ${s.passed}/${s.trials} | ${s.meanScore.toFixed(3)} | ${tok(s.meanPeakContextTokens)} | ${usd(s.totalCostUsd)} | ${sec(s.medianLatencyMs)} | ${caught} |`)
    }
  }
  return lines.join('\n') + '\n'
}
