import {readFileSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {isObject} from '../../utils/object.ts'
import {
  auroc,
  calibrationBins,
  gradeQa,
  mcnemarExact,
  mean,
  openAIListRates,
  pairedBootstrapCI,
  paretoSweep,
  percentile,
  type CalibrationPoint,
  type PairedCascadeSample,
  type ParetoPoint,
} from './grade.ts'
import {inspectRunUsage, type SessionUsageSummary} from './history-usage.ts'
import type {BenchmarkItem} from './run.ts'

type RawArmResult = Readonly<{
  arm: string
  session: string | null
  status: string
  value: unknown
  ms: number
}>

type RawBlock = Readonly<{
  study: string
  dataset: string
  id: string
  hash: string
  repeat: number
  results: readonly RawArmResult[]
}>

type TrialRow = Readonly<{
  run: string
  study: string
  dataset: string
  id: string
  hash: string
  repeat: number
  arm: string
  status: string
  session: string | null
  ms: number
  em: 0 | 1
  f1: number
  draftEm: 0 | 1 | null
  draftF1: number | null
  answer: string
  gold: string
  steps: number | null
  fastSteps: number | null
  escalated: string
  confidence: number | null
  evidenceComplete: number | null
  answerGrounded: number | null
  answerDirect: number | null
  selectedCount: number | null
  docCount: number
  generationCalls: number
  classificationCalls: number
  fastCalls: number
  frontierCalls: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  reasoningTokens: number
  billedOpenRouterUsd: number
  openAIApiEquivUsd: number
  totalApiEquivUsd: number
  unpricedCalls: number
  classificationDurationMs: number
}>

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (/[",\n\r]/.test(str)) return `"${str.replaceAll('"', '""')}"`
  return str
}

function toCsv(rows: readonly Record<string, unknown>[]): string {
  if (!rows.length) return ''
  const headers = [...new Set(rows.flatMap(r => Object.keys(r)))]
  const lines = [headers.join(',')]
  for (const row of rows) {
    lines.push(headers.map(h => csvEscape(row[h])).join(','))
  }
  return lines.join('\n') + '\n'
}

const pct = (v: number | null, digits = 1) => v === null ? '—' : `${(v * 100).toFixed(digits)}%`
const num = (v: number | null, digits = 2) => v === null ? '—' : v.toFixed(digits)
const usdPer100 = (v: number | null) => v === null ? '—' : `$${(v * 100).toFixed(4)}`

function loadGoldMap(dataPath: string): Map<string, BenchmarkItem> {
  const map = new Map<string, BenchmarkItem>()
  const raw = readFileSync(resolve(dataPath), 'utf8')
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const item = JSON.parse(line) as BenchmarkItem
    map.set(`${item.dataset}\0${item.id}`, item)
  }
  return map
}

type ArmAggregate = Readonly<{
  study: string
  dataset: string
  arm: string
  n: number
  completed: number
  em: number
  f1: number
  medianMs: number
  p90Ms: number
  meanMs: number
  meanSteps: number
  meanFastCalls: number
  meanFrontierCalls: number
  meanJevCalls: number
  meanInputTokens: number
  meanCachedTokens: number
  meanOutputTokens: number
  meanReasoningTokens: number
  billedJevUsdPer100: number
  openAIUsdPer100: number
  totalUsdPer100: number
  meanTotalUsd: number
  escalatedNoneRate: number
  escalatedSynthRate: number
  escalatedRetrieveRate: number
  meanJevMs: number
  unpricedCalls: number
}>

function aggregateRows(study: string, dataset: string, arm: string, rows: readonly TrialRow[]): ArmAggregate {
  const n = rows.length
  const completed = rows.filter(r => r.status === 'completed').length
  const msList = rows.map(r => r.ms)
  const stepsList = rows.map(r => r.steps).filter((v): v is number => v !== null)
  const totalUsdMean = mean(rows.map(r => r.totalApiEquivUsd)) ?? 0
  const jevUsdMean = mean(rows.map(r => r.billedOpenRouterUsd)) ?? 0
  const openAIUsdMean = mean(rows.map(r => r.openAIApiEquivUsd)) ?? 0

  return {
    study,
    dataset,
    arm,
    n,
    completed,
    em: mean(rows.map(r => r.em)) ?? 0,
    f1: mean(rows.map(r => r.f1)) ?? 0,
    medianMs: percentile(msList, 0.5) ?? 0,
    p90Ms: percentile(msList, 0.9) ?? 0,
    meanMs: mean(msList) ?? 0,
    meanSteps: mean(stepsList) ?? 0,
    meanFastCalls: mean(rows.map(r => r.fastCalls)) ?? 0,
    meanFrontierCalls: mean(rows.map(r => r.frontierCalls)) ?? 0,
    meanJevCalls: mean(rows.map(r => r.classificationCalls)) ?? 0,
    meanInputTokens: mean(rows.map(r => r.inputTokens)) ?? 0,
    meanCachedTokens: mean(rows.map(r => r.cachedTokens)) ?? 0,
    meanOutputTokens: mean(rows.map(r => r.outputTokens)) ?? 0,
    meanReasoningTokens: mean(rows.map(r => r.reasoningTokens)) ?? 0,
    billedJevUsdPer100: jevUsdMean * 100,
    openAIUsdPer100: openAIUsdMean * 100,
    totalUsdPer100: totalUsdMean * 100,
    meanTotalUsd: totalUsdMean,
    escalatedNoneRate: rows.filter(r => r.escalated === 'none').length / (n || 1),
    escalatedSynthRate: rows.filter(r => r.escalated === 'synthesize').length / (n || 1),
    escalatedRetrieveRate: rows.filter(r => r.escalated === 'retrieve' || r.escalated === 'retrieve-early').length / (n || 1),
    meanJevMs: mean(rows.map(r => r.classificationDurationMs)) ?? 0,
    unpricedCalls: rows.reduce((s, r) => s + r.unpricedCalls, 0),
  }
}

type PairComparison = Readonly<{
  study: string
  armA: string
  armB: string
  pairedN: number
  emA: number
  emB: number
  emDelta: number
  emCiLow: number
  emCiHigh: number
  f1Delta: number
  f1CiLow: number
  f1CiHigh: number
  aWins: number
  bWins: number
  mcnemarP: number
  costRatioBOverA: number | null
  speedupBOverA: number | null
}>

function compareArms(study: string, rows: readonly TrialRow[], armA: string, armB: string): PairComparison | null {
  const byKey = new Map<string, {a?: TrialRow; b?: TrialRow}>()
  for (const row of rows) {
    if (row.study !== study || (row.arm !== armA && row.arm !== armB)) continue
    const key = `${row.dataset}\0${row.id}\0${row.repeat}`
    const slot = byKey.get(key) ?? {}
    if (row.arm === armA) slot.a = row
    else slot.b = row
    byKey.set(key, slot)
  }
  const pairs = [...byKey.values()].filter((p): p is {a: TrialRow; b: TrialRow} => Boolean(p.a && p.b))
  if (!pairs.length) return null

  let aWins = 0
  let bWins = 0
  const emDiffs: number[] = []
  const f1Diffs: number[] = []
  for (const {a, b} of pairs) {
    if (a.em === 1 && b.em === 0) aWins++
    if (a.em === 0 && b.em === 1) bWins++
    emDiffs.push(a.em - b.em)
    f1Diffs.push(a.f1 - b.f1)
  }
  const emCi = pairedBootstrapCI(emDiffs)!
  const f1Ci = pairedBootstrapCI(f1Diffs)!
  const meanUsdA = mean(pairs.map(p => p.a.totalApiEquivUsd)) ?? 0
  const meanUsdB = mean(pairs.map(p => p.b.totalApiEquivUsd)) ?? 0
  const medMsA = percentile(pairs.map(p => p.a.ms), 0.5) ?? 0
  const medMsB = percentile(pairs.map(p => p.b.ms), 0.5) ?? 0

  return {
    study,
    armA,
    armB,
    pairedN: pairs.length,
    emA: mean(pairs.map(p => p.a.em)) ?? 0,
    emB: mean(pairs.map(p => p.b.em)) ?? 0,
    emDelta: emCi.mean,
    emCiLow: emCi.low,
    emCiHigh: emCi.high,
    f1Delta: f1Ci.mean,
    f1CiLow: f1Ci.low,
    f1CiHigh: f1Ci.high,
    aWins,
    bWins,
    mcnemarP: mcnemarExact(aWins, bWins),
    costRatioBOverA: meanUsdA > 0 ? meanUsdB / meanUsdA : null,
    speedupBOverA: medMsA > 0 ? medMsB / medMsA : null,
  }
}

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function buildParetoSvg(
  title: string,
  xLabel: string,
  pareto: readonly ParetoPoint[],
  arms: readonly ArmAggregate[],
  xOfPareto: (p: ParetoPoint) => number,
  xOfArm: (a: ArmAggregate) => number,
  formatX: (x: number) => string,
): string {
  const width = 620
  const height = 340
  const pad = {top: 34, right: 32, bottom: 52, left: 62}
  const plotW = width - pad.left - pad.right
  const plotH = height - pad.top - pad.bottom

  const allX = [...pareto.map(xOfPareto), ...arms.map(xOfArm)].filter(Number.isFinite)
  const allY = [...pareto.map(p => p.em * 100), ...arms.map(a => a.em * 100)].filter(Number.isFinite)
  const maxX = Math.max(1e-6, ...allX) * 1.12
  const minY = Math.max(0, Math.floor((Math.min(...allY, 100) - 8) / 10) * 10)
  const maxY = Math.min(100, Math.ceil((Math.max(...allY, 0) + 8) / 10) * 10)
  const spanY = Math.max(10, maxY - minY)

  const sx = (x: number) => pad.left + (x / maxX) * plotW
  const sy = (y: number) => pad.top + plotH - ((y - minY) / spanY) * plotH

  const gridLines: string[] = []
  for (let i = 0; i <= 4; i++) {
    const yVal = minY + (spanY * i) / 4
    const y = sy(yVal)
    gridLines.push(`<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${pad.left + plotW}" y2="${y.toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3,3"/>`)
    gridLines.push(`<text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#4b5563">${yVal.toFixed(0)}%</text>`)
    const xVal = (maxX * i) / 4
    const x = sx(xVal)
    gridLines.push(`<line x1="${x.toFixed(1)}" y1="${pad.top}" x2="${x.toFixed(1)}" y2="${pad.top + plotH}" stroke="#f3f4f6"/>`)
    gridLines.push(`<text x="${x.toFixed(1)}" y="${pad.top + plotH + 18}" text-anchor="middle" font-size="11" fill="#4b5563">${escapeHtml(formatX(xVal))}</text>`)
  }

  const pathPoints = pareto.map(p => `${sx(xOfPareto(p)).toFixed(1)},${sy(p.em * 100).toFixed(1)}`).join(' ')
  const colors: Record<string, string> = {
    'fast-fixed': '#6b7280',
    'fast-self-stop': '#7c3aed',
    'fast-jev-stop': '#2563eb',
    cascade: '#16a34a',
    'frontier-self-stop': '#dc2626',
    'filter-all': '#6b7280',
    'filter-batch': '#2563eb',
    'filter-each': '#d97706',
    'filter-cascade': '#16a34a',
    'frontier-all': '#dc2626',
  }

  const armDots = arms.map(a => {
    const cx = sx(xOfArm(a))
    const cy = sy(a.em * 100)
    const color = colors[a.arm] ?? '#111827'
    const labelOffset = a.arm === 'cascade' ? -12 : 16
    return [
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
      `<text x="${(cx + 9).toFixed(1)}" y="${(cy + labelOffset / 2).toFixed(1)}" font-size="12" font-weight="600" fill="${color}">${escapeHtml(a.arm)} (${(a.em * 100).toFixed(1)}%)</text>`,
    ].join('\n')
  }).join('\n')

  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;max-width:100%">
  <text x="${width / 2}" y="22" text-anchor="middle" font-size="14" font-weight="700" fill="#111827">${escapeHtml(title)}</text>
  ${gridLines.join('\n  ')}
  <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#9ca3af"/>
  <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#9ca3af"/>
  ${pareto.length ? `<polyline fill="none" stroke="#93c5fd" stroke-width="2.5" stroke-dasharray="5,3" points="${pathPoints}"/>` : ''}
  ${pareto.map(p => `<circle cx="${sx(xOfPareto(p)).toFixed(1)}" cy="${sy(p.em * 100).toFixed(1)}" r="3.5" fill="#60a5fa"><title>tau=${p.tau.toFixed(2)}, esc=${(p.escalationRate * 100).toFixed(0)}%, EM=${(p.em * 100).toFixed(1)}%</title></circle>`).join('\n  ')}
  ${armDots}
  <text x="${pad.left + plotW / 2}" y="${height - 10}" text-anchor="middle" font-size="12" fill="#374151">${escapeHtml(xLabel)}</text>
  <text x="16" y="${pad.top + plotH / 2}" text-anchor="middle" font-size="12" fill="#374151" transform="rotate(-90 16 ${pad.top + plotH / 2})">Exact Match (%)</text>
</svg>`
}

function buildHtmlReport(
  overall: readonly ArmAggregate[],
  byDataset: readonly ArmAggregate[],
  comparisons: readonly PairComparison[],
  pareto: readonly ParetoPoint[],
  filterPareto: readonly ParetoPoint[],
  calibrationSummary: readonly {study: string; metric: string; n: number; auroc: number | null; ece: number | null}[],
  runs: readonly string[],
): string {
  const cascadeArms = overall.filter(a => a.study === 'cascade')
  const filterArms = overall.filter(a => a.study === 'filter')
  const costSvg = cascadeArms.length
    ? buildParetoSvg(
      'Study 1 (Agentic Research): EM vs API-Equivalent Cost ($ / 100)',
      'API-Equivalent Cost ($ per 100 queries)',
      pareto,
      cascadeArms,
      p => p.meanUsd * 100,
      a => a.totalUsdPer100,
      x => `$${x.toFixed(2)}`,
    )
    : ''
  const latSvg = cascadeArms.length
    ? buildParetoSvg(
      'Study 1 (Agentic Research): EM vs Median Latency (seconds)',
      'Median Session Latency (seconds)',
      pareto,
      cascadeArms,
      p => p.medianMs / 1000,
      a => a.medianMs / 1000,
      x => `${x.toFixed(1)}s`,
    )
    : ''
  const filterCostSvg = filterArms.length
    ? buildParetoSvg(
      'Study 2 (Top-K RAG Filter + Cascade): EM vs API-Equivalent Cost ($ / 100)',
      'API-Equivalent Cost ($ per 100 queries)',
      filterPareto,
      filterArms,
      p => p.meanUsd * 100,
      a => a.totalUsdPer100,
      x => `$${x.toFixed(3)}`,
    )
    : ''
  const filterLatSvg = filterArms.length
    ? buildParetoSvg(
      'Study 2 (Top-K RAG Filter + Cascade): EM vs Median Latency (seconds)',
      'Median Session Latency (seconds)',
      filterPareto,
      filterArms,
      p => p.medianMs / 1000,
      a => a.medianMs / 1000,
      x => `${x.toFixed(1)}s`,
    )
    : ''

  const armRowsHtml = overall.map(a => `<tr>
    <td>${escapeHtml(a.study)}</td>
    <td><strong>${escapeHtml(a.arm)}</strong></td>
    <td>${a.completed}/${a.n}</td>
    <td><strong>${pct(a.em)}</strong></td>
    <td>${pct(a.f1)}</td>
    <td>${num(a.medianMs / 1000, 2)}s</td>
    <td>${num(a.p90Ms / 1000, 2)}s</td>
    <td>${num(a.meanSteps, 2)}</td>
    <td>${num(a.meanFastCalls, 1)} / ${num(a.meanFrontierCalls, 1)} / ${num(a.meanJevCalls, 1)}</td>
    <td>$${a.billedJevUsdPer100.toFixed(4)}</td>
    <td>$${a.totalUsdPer100.toFixed(4)}</td>
    <td>${pct(1 - a.escalatedNoneRate, 1)}</td>
  </tr>`).join('\n')

  const dsRowsHtml = byDataset.map(a => `<tr>
    <td>${escapeHtml(a.study)}</td>
    <td>${escapeHtml(a.dataset)}</td>
    <td><strong>${escapeHtml(a.arm)}</strong></td>
    <td>${a.completed}/${a.n}</td>
    <td><strong>${pct(a.em)}</strong></td>
    <td>${pct(a.f1)}</td>
    <td>${num(a.medianMs / 1000, 2)}s</td>
    <td>${num(a.meanSteps, 2)}</td>
    <td>$${a.totalUsdPer100.toFixed(4)}</td>
    <td>${pct(1 - a.escalatedNoneRate, 1)}</td>
  </tr>`).join('\n')

  const cmpRowsHtml = comparisons.map(c => `<tr>
    <td>${escapeHtml(c.study)}</td>
    <td><strong>${escapeHtml(c.armA)}</strong> vs ${escapeHtml(c.armB)}</td>
    <td>${c.pairedN}</td>
    <td>${(c.emDelta * 100).toFixed(1)} pp [${(c.emCiLow * 100).toFixed(1)}, ${(c.emCiHigh * 100).toFixed(1)}]</td>
    <td>${(c.f1Delta * 100).toFixed(1)} pp [${(c.f1CiLow * 100).toFixed(1)}, ${(c.f1CiHigh * 100).toFixed(1)}]</td>
    <td>${c.aWins} / ${c.bWins}</td>
    <td>${c.mcnemarP.toFixed(4)}</td>
    <td>${c.costRatioBOverA ? `${c.costRatioBOverA.toFixed(2)}x cheaper` : '—'}</td>
    <td>${c.speedupBOverA ? `${c.speedupBOverA.toFixed(2)}x faster` : '—'}</td>
  </tr>`).join('\n')

  const calRowsHtml = calibrationSummary.map(c => `<tr>
    <td>${escapeHtml(c.study)}</td>
    <td><code>${escapeHtml(c.metric)}</code></td>
    <td>${c.n}</td>
    <td><strong>${c.auroc !== null ? c.auroc.toFixed(3) : '—'}</strong></td>
    <td>${c.ece !== null ? c.ece.toFixed(3) : '—'}</td>
  </tr>`).join('\n')

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <title>Berry Compound AI Systems Benchmark</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #111827; background: #f9fafb; max-width: 1280px; margin: 0 auto; padding: 28px; line-height: 1.5; }
    h1, h2 { margin-top: 28px; }
    .note { background: #eff6ff; border: 1px solid #bfdbfe; padding: 12px 16px; border-radius: 8px; font-size: 13px; color: #1e3a8a; }
    .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(560px, 1fr)); gap: 20px; margin: 20px 0; }
    table { border-collapse: collapse; width: 100%; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; margin: 12px 0 24px; font-size: 13px; }
    th, td { padding: 8px 10px; border-bottom: 1px solid #e5e7eb; text-align: left; }
    th { background: #f3f4f6; font-weight: 600; }
    tr:hover td { background: #f9fafb; }
  </style>
</head>
<body>
  <h1>Berry Runtime — Compound AI Systems Benchmark</h1>
  <p>System 1 semantic control (<code>openrouter/typesafe/jev-1.14</code>) + System 2 OpenAI generator cascade (<code>openai/gpt-6-luna</code> → <code>openai/gpt-6.2-sol</code>). Runs: ${escapeHtml(runs.join(', '))}</p>
  <div class="note">
    <strong>Cost accounting provenance:</strong> OpenRouter Jev USD is actual billed spend from Berry's <code>openModelAllowance</code> receipts.
    OpenAI generator tokens were measured directly from Berry's durable <code>runtime.sqlite</code> History on a ChatGPT OAuth connection and converted to API-equivalent USD using published OpenAI standard API list prices (<code>gpt-6-luna</code>: $0.10/$0.01/$0.50 per 1M; <code>gpt-6.2-sol</code>: $2.00/$0.20/$10.00 per 1M).
  </div>
  ${costSvg ? `<div class="charts">${costSvg}${latSvg}</div>` : ''}
  ${filterCostSvg ? `<div class="charts">${filterCostSvg}${filterLatSvg}</div>` : ''}
  <h2>Overall Summary</h2>
  <table>
    <thead><tr><th>Study</th><th>Arm</th><th>OK/N</th><th>EM</th><th>F1</th><th>Med Lat</th><th>P90 Lat</th><th>Steps</th><th>Calls (Fast/Front/Jev)</th><th>Billed Jev $/100</th><th>Total API-Eq $/100</th><th>Escalated</th></tr></thead>
    <tbody>${armRowsHtml}</tbody>
  </table>
  <h2>Paired Statistical Comparisons</h2>
  <table>
    <thead><tr><th>Study</th><th>Comparison (A vs B)</th><th>Paired N</th><th>EM Δ [95% CI]</th><th>F1 Δ [95% CI]</th><th>A/B Wins</th><th>McNemar p</th><th>Cost (B/A)</th><th>Median Lat (B/A)</th></tr></thead>
    <tbody>${cmpRowsHtml}</tbody>
  </table>
  <h2>System 1 Calibration (Jev 1.14 <code>noul</code> on fast drafts)</h2>
  <table>
    <thead><tr><th>Study</th><th>Predicate</th><th>N</th><th>AUROC</th><th>ECE (10 bins)</th></tr></thead>
    <tbody>${calRowsHtml}</tbody>
  </table>
  <h2>Per-Dataset Breakdown</h2>
  <table>
    <thead><tr><th>Study</th><th>Dataset</th><th>Arm</th><th>OK/N</th><th>EM</th><th>F1</th><th>Med Lat</th><th>Steps</th><th>Total API-Eq $/100</th><th>Escalated</th></tr></thead>
    <tbody>${dsRowsHtml}</tbody>
  </table>
</body>
</html>`
}

async function main() {
  const {values} = parseArgs({
    options: {
      runs: {type: 'string', multiple: true},
      data: {type: 'string', default: join(import.meta.dirname, 'data/multihop-150.jsonl')},
      out: {type: 'string'},
    },
  })

  if (!values.runs?.length || !values.out) {
    console.error('Usage: node bench/compound-ai/report.ts --runs DIR [--runs DIR2] --data PATH --out DIR')
    process.exit(1)
  }

  const goldMap = loadGoldMap(values.data)
  const stop = new AbortController()
  const allRows: TrialRow[] = []
  const runNames: string[] = []

  for (const rawDir of values.runs) {
    const runDir = resolve(rawDir)
    const runName = runDir.split('/').at(-1) ?? runDir
    runNames.push(runName)
    const blocks: RawBlock[] = readFileSync(join(runDir, 'trials.jsonl'), 'utf8')
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line) as RawBlock)

    const sessionIds = blocks.flatMap(b => b.results.map(r => r.session).filter((s): s is string => Boolean(s)))
    const usageBySession = await inspectRunUsage(runDir, sessionIds, stop.signal)

    for (const block of blocks) {
      const item = goldMap.get(`${block.dataset}\0${block.id}`)
      if (!item) throw new Error(`Missing gold item for ${block.dataset}/${block.id}`)
      for (const result of block.results) {
        const val = isObject(result.value) ? result.value : null
        const answer = result.status === 'completed' && val && typeof val.answer === 'string' ? val.answer : ''
        const score = result.status === 'completed' ? gradeQa(answer, item.gold) : {em: 0 as const, f1: 0}
        const draftScore = result.status === 'completed' && val && typeof val.draft === 'string' ? gradeQa(val.draft, item.gold) : null
        const ver = val && isObject(val.verification) ? val.verification : null
        const usage: SessionUsageSummary | undefined = result.session ? usageBySession.get(result.session) : undefined

        allRows.push({
          run: runName,
          study: block.study,
          dataset: block.dataset,
          id: block.id,
          hash: block.hash,
          repeat: block.repeat,
          arm: result.arm,
          status: result.status,
          session: result.session,
          ms: result.ms,
          em: score.em,
          f1: score.f1,
          draftEm: draftScore ? draftScore.em : null,
          draftF1: draftScore ? draftScore.f1 : null,
          answer,
          gold: item.gold.join(' | '),
          steps: val && typeof val.steps === 'number' ? val.steps : null,
          fastSteps: val && typeof val.fastSteps === 'number' ? val.fastSteps : null,
          escalated: val && typeof val.escalated === 'string' ? val.escalated : 'none',
          confidence: ver && typeof ver.confidence === 'number' ? ver.confidence : null,
          evidenceComplete: ver && typeof ver.evidenceComplete === 'number' ? ver.evidenceComplete : null,
          answerGrounded: ver && typeof ver.answerGrounded === 'number' ? ver.answerGrounded : null,
          answerDirect: ver && typeof ver.answerDirect === 'number' ? ver.answerDirect : null,
          selectedCount: val && Array.isArray(val.selected) ? val.selected.length : null,
          docCount: item.task.documents.length,
          generationCalls: usage?.generationCalls ?? 0,
          classificationCalls: usage?.classificationCalls ?? 0,
          fastCalls: usage?.fastCalls ?? 0,
          frontierCalls: usage?.frontierCalls ?? 0,
          inputTokens: usage?.inputTokens ?? 0,
          cachedTokens: usage?.cachedTokens ?? 0,
          outputTokens: usage?.outputTokens ?? 0,
          reasoningTokens: usage?.reasoningTokens ?? 0,
          billedOpenRouterUsd: usage?.billedOpenRouterUsd ?? 0,
          openAIApiEquivUsd: usage?.openAIApiEquivUsd ?? 0,
          totalApiEquivUsd: usage?.totalApiEquivUsd ?? 0,
          unpricedCalls: usage?.unpricedCalls ?? 0,
          classificationDurationMs: usage?.classificationDurationMs ?? 0,
        })
      }
    }
  }

  const outDir = resolve(values.out)
  await mkdir(outDir, {recursive: true})

  const studyIds = [...new Set(allRows.map(r => r.study))]
  const datasets = [...new Set(allRows.map(r => r.dataset))].sort()
  const armOrder = ['fast-fixed', 'fast-self-stop', 'fast-jev-stop', 'cascade', 'frontier-self-stop', 'filter-all', 'filter-batch', 'filter-each', 'filter-cascade', 'frontier-all']
  const sortArms = (arms: string[]) => arms.sort((a, b) => {
    const ia = armOrder.indexOf(a)
    const ib = armOrder.indexOf(b)
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
  })

  const overall: ArmAggregate[] = []
  const byDataset: ArmAggregate[] = []
  for (const study of studyIds) {
    const sRows = allRows.filter(r => r.study === study)
    const arms = sortArms([...new Set(sRows.map(r => r.arm))])
    for (const arm of arms) {
      overall.push(aggregateRows(study, 'ALL', arm, sRows.filter(r => r.arm === arm)))
      for (const ds of datasets) {
        const subset = sRows.filter(r => r.arm === arm && r.dataset === ds)
        if (subset.length) byDataset.push(aggregateRows(study, ds, arm, subset))
      }
    }
  }

  const comparisonPairs: readonly [string, string, string][] = [
    ['cascade', 'cascade', 'frontier-self-stop'],
    ['cascade', 'cascade', 'fast-jev-stop'],
    ['cascade', 'cascade', 'fast-self-stop'],
    ['cascade', 'fast-jev-stop', 'fast-self-stop'],
    ['cascade', 'fast-jev-stop', 'fast-fixed'],
    ['cascade', 'fast-self-stop', 'fast-fixed'],
    ['cascade', 'frontier-self-stop', 'fast-self-stop'],
    ['cascade', 'frontier-self-stop', 'fast-fixed'],
    ['filter', 'filter-cascade', 'frontier-all'],
    ['filter', 'filter-cascade', 'filter-batch'],
    ['filter', 'filter-batch', 'filter-all'],
    ['filter', 'filter-batch', 'filter-each'],
    ['filter', 'frontier-all', 'filter-all'],
  ]
  const comparisons = comparisonPairs
    .map(([study, a, b]) => compareArms(study, allRows, a, b))
    .filter((c): c is PairComparison => c !== null)

  // Calibration on fast drafts across both studies:
  // - Study 1 (cascade): fast-jev-stop draft answers
  // - Study 2 (filter): filter-cascade pre-escalation fast drafts
  const metricNames = ['confidence', 'evidenceComplete', 'answerGrounded', 'answerDirect'] as const
  const cascadeDrafts = allRows.filter(r => r.study === 'cascade' && r.arm === 'fast-jev-stop' && r.status === 'completed' && r.confidence !== null)
  const filterDrafts = allRows.filter(r => r.study === 'filter' && r.arm === 'filter-cascade' && r.status === 'completed' && r.confidence !== null && r.draftEm !== null)

  const calibrationSummary: {study: string; metric: string; n: number; auroc: number | null; ece: number | null}[] = []
  for (const [studyLabel, sourceRows, getCorrect] of [
    ['cascade (fast-jev-stop)', cascadeDrafts, (r: TrialRow) => r.em],
    ['filter (filter-cascade draft)', filterDrafts, (r: TrialRow) => r.draftEm!],
  ] as const) {
    if (!sourceRows.length) continue
    for (const metric of metricNames) {
      const pts: CalibrationPoint[] = sourceRows
        .filter(r => r[metric] !== null)
        .map(r => ({score: r[metric]!, correct: getCorrect(r)}))
      calibrationSummary.push({
        study: studyLabel,
        metric,
        n: pts.length,
        auroc: auroc(pts),
        ece: calibrationBins(pts, 10).ece,
      })
    }
  }

  const confPoints: CalibrationPoint[] = (cascadeDrafts.length ? cascadeDrafts : filterDrafts)
    .map(r => ({score: r.confidence!, correct: cascadeDrafts.length ? r.em : r.draftEm!}))
  const confBins = calibrationBins(confPoints, 10).bins

  // Pareto sweep across tau using paired (fast-jev-stop, frontier-self-stop) for cascade
  // and paired (filter-cascade draft + filter-batch cost, frontier-all) for filter.
  const thresholds = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1.01]
  const pairedForPareto = new Map<string, {fast?: TrialRow; frontier?: TrialRow}>()
  for (const r of allRows) {
    if (r.study !== 'cascade') continue
    const key = `${r.dataset}\0${r.id}\0${r.repeat}`
    const slot = pairedForPareto.get(key) ?? {}
    if (r.arm === 'fast-jev-stop') slot.fast = r
    if (r.arm === 'frontier-self-stop') slot.frontier = r
    pairedForPareto.set(key, slot)
  }
  const paretoSamples: PairedCascadeSample[] = [...pairedForPareto.values()]
    .filter((p): p is {fast: TrialRow; frontier: TrialRow} => Boolean(p.fast && p.frontier && p.fast.confidence !== null))
    .map(({fast, frontier}) => ({
      confidence: fast.confidence!,
      fastEm: fast.em,
      fastF1: fast.f1,
      fastUsd: fast.totalApiEquivUsd,
      fastMs: fast.ms,
      frontierEm: frontier.em,
      frontierF1: frontier.f1,
      frontierUsd: frontier.totalApiEquivUsd,
      frontierMs: frontier.ms,
    }))
  const pareto = paretoSweep(paretoSamples, thresholds)

  const pairedFilterPareto = new Map<string, {batch?: TrialRow; cascade?: TrialRow; frontier?: TrialRow}>()
  for (const r of allRows) {
    if (r.study !== 'filter') continue
    const key = `${r.dataset}\0${r.id}\0${r.repeat}`
    const slot = pairedFilterPareto.get(key) ?? {}
    if (r.arm === 'filter-batch') slot.batch = r
    if (r.arm === 'filter-cascade') slot.cascade = r
    if (r.arm === 'frontier-all') slot.frontier = r
    pairedFilterPareto.set(key, slot)
  }
  const filterParetoSamples: PairedCascadeSample[] = [...pairedFilterPareto.values()]
    .filter((p): p is {batch: TrialRow; cascade: TrialRow; frontier: TrialRow} =>
      Boolean(p.batch && p.cascade && p.frontier && p.cascade.confidence !== null && p.cascade.draftEm !== null && p.cascade.draftF1 !== null))
    .map(({batch, cascade, frontier}) => ({
      confidence: cascade.confidence!,
      fastEm: cascade.draftEm!,
      fastF1: cascade.draftF1!,
      fastUsd: batch.totalApiEquivUsd + Math.max(0, cascade.billedOpenRouterUsd - batch.billedOpenRouterUsd),
      fastMs: batch.ms + 500,
      frontierEm: frontier.em,
      frontierF1: frontier.f1,
      frontierUsd: frontier.totalApiEquivUsd,
      frontierMs: frontier.ms,
    }))
  const filterPareto = paretoSweep(filterParetoSamples, thresholds)

  const failures = allRows.filter(r => r.status !== 'completed')

  // Write CSVs
  await writeFile(join(outDir, 'arms.csv'), toCsv(overall as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'datasets.csv'), toCsv(byDataset as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'trials.csv'), toCsv(allRows as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'pareto.csv'), toCsv(pareto as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'pareto-filter.csv'), toCsv(filterPareto as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'calibration.csv'), toCsv(confBins as unknown as Record<string, unknown>[]))
  await writeFile(join(outDir, 'failures.csv'), toCsv(failures as unknown as Record<string, unknown>[]))

  // Build Markdown summary
  const md: string[] = [
    '# Berry Runtime — Compound AI Systems Benchmark Report',
    '',
    `- **Runs:** ${runNames.join(', ')}`,
    `- **Total trials recorded:** ${allRows.length} (${allRows.length - failures.length} completed, ${failures.length} non-completed — all retained in denominator)`,
    `- **System 1 (Classifier):** \`openrouter/typesafe/jev-1.14\` (billed receipts via Berry \`openModelAllowance\`)`,
    `- **System 2 (Generators):** \`openai/gpt-6-luna\` (fast) & \`openai/gpt-6.2-sol\` (frontier) on OpenAI provider`,
    '',
    '> **Cost accounting note:** OpenRouter Jev spend is actual billed USD from Berry receipts. OpenAI generator tokens were measured directly from Berry\'s durable `runtime.sqlite` History on a ChatGPT OAuth session and converted to API-equivalent USD using published OpenAI standard API list prices (`gpt-6-luna`: \\$0.10/\\$0.01/\\$0.50 per 1M; `gpt-6.2-sol`: \\$2.00/\\$0.20/\\$10.00 per 1M).',
    '',
    '## 1. Overall Results',
    '',
    '| Study | Arm | OK/N | EM | F1 | Med Lat | P90 Lat | Mean Steps | Calls (Fast / Frontier / Jev) | Billed Jev \\$/100 | OpenAI API-Eq \\$/100 | Total API-Eq \\$/100 | Escalated (None / Synth / Retrieve) |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|',
    ...overall.map(a =>
      `| ${a.study} | **${a.arm}** | ${a.completed}/${a.n} | **${pct(a.em)}** | ${pct(a.f1)} | ${num(a.medianMs / 1000, 2)}s | ${num(a.p90Ms / 1000, 2)}s | ${num(a.meanSteps, 2)} | ${num(a.meanFastCalls, 1)} / ${num(a.meanFrontierCalls, 1)} / ${num(a.meanJevCalls, 1)} | ${usdPer100(a.billedJevUsdPer100 / 100)} | ${usdPer100(a.openAIUsdPer100 / 100)} | ${usdPer100(a.totalUsdPer100 / 100)} | ${pct(a.escalatedNoneRate, 0)} / ${pct(a.escalatedSynthRate, 0)} / ${pct(a.escalatedRetrieveRate, 0)} |`,
    ),
    '',
    '## 2. Paired Statistical Comparisons',
    '',
    '| Study | Comparison (A vs B) | Paired N | EM Δ (A − B) [95% CI] | F1 Δ (A − B) [95% CI] | Discordant (A/B wins) | Exact McNemar p | Cost Ratio (B/A) | Median Latency Ratio (B/A) |',
    '|---|---|---:|---|---|---|---:|---:|---:|',
    ...comparisons.map(c =>
      `| ${c.study} | **${c.armA}** vs ${c.armB} | ${c.pairedN} | ${(c.emDelta * 100).toFixed(1)} pp [${(c.emCiLow * 100).toFixed(1)}, ${(c.emCiHigh * 100).toFixed(1)}] | ${(c.f1Delta * 100).toFixed(1)} pp [${(c.f1CiLow * 100).toFixed(1)}, ${(c.f1CiHigh * 100).toFixed(1)}] | ${c.aWins} / ${c.bWins} | ${c.mcnemarP.toFixed(4)} | ${c.costRatioBOverA ? `${c.costRatioBOverA.toFixed(2)}×` : '—'} | ${c.speedupBOverA ? `${c.speedupBOverA.toFixed(2)}×` : '—'} |`,
    ),
    '',
    '## 3. System 1 Calibration (`typesafe/jev-1.14` `noul` on fast drafts)',
    '',
    '| Study | Predicate | N | AUROC (EM separation) | ECE (10 bins) |',
    '|---|---|---:|---:|---:|',
    ...calibrationSummary.map(c =>
      `| ${c.study} | \`${c.metric}\` | ${c.n} | **${c.auroc !== null ? c.auroc.toFixed(3) : '—'}** | ${c.ece !== null ? c.ece.toFixed(3) : '—'} |`,
    ),
    '',
    '## 4. Per-Dataset Breakdown',
    '',
    '| Study | Dataset | Arm | OK/N | EM | F1 | Med Lat | Mean Steps | Total API-Eq \\$/100 | Escalated % |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|',
    ...byDataset.map(a =>
      `| ${a.study} | ${a.dataset} | **${a.arm}** | ${a.completed}/${a.n} | **${pct(a.em)}** | ${pct(a.f1)} | ${num(a.medianMs / 1000, 2)}s | ${num(a.meanSteps, 2)} | ${usdPer100(a.totalUsdPer100 / 100)} | ${pct(1 - a.escalatedNoneRate, 1)} |`,
    ),
    '',
  ]

  if (pareto.length) {
    md.push(
      '## 5a. Offline Pareto Threshold Sweep — Study 1 (`cascade`)',
      '',
      '| Threshold `τ` | Escalation % | EM | F1 | Mean API-Eq \\$/100 | Median Latency |',
      '|---:|---:|---:|---:|---:|---:|',
      ...pareto.map(p =>
        `| ${p.tau.toFixed(2)} | ${pct(p.escalationRate, 1)} | ${pct(p.em)} | ${pct(p.f1)} | ${usdPer100(p.meanUsd)} | ${num(p.medianMs / 1000, 2)}s |`,
      ),
      '',
    )
  }

  if (filterPareto.length) {
    md.push(
      '## 5b. Offline Pareto Threshold Sweep — Study 2 (`filter`)',
      '',
      '| Threshold `τ` | Escalation % | EM | F1 | Mean API-Eq \\$/100 | Median Latency |',
      '|---:|---:|---:|---:|---:|---:|',
      ...filterPareto.map(p =>
        `| ${p.tau.toFixed(2)} | ${pct(p.escalationRate, 1)} | ${pct(p.em)} | ${pct(p.f1)} | ${usdPer100(p.meanUsd)} | ${num(p.medianMs / 1000, 2)}s |`,
      ),
      '',
    )
  }

  md.push(
    '## 6. Pricing Rates Reference',
    '',
    ...Object.entries(openAIListRates).map(([m, r]) => `- \`openai/${m}\`: \\$${r.inputPerMillion}/M input, \\$${r.cachedInputPerMillion}/M cached input, \\$${r.outputPerMillion}/M output (${r.source})`),
    '- `openrouter/typesafe/jev-1.14`: actual billed USD from Berry `openModelAllowance` receipts (`$0.042/M` input, `$0` output)',
    '',
  )

  await writeFile(join(outDir, 'summary.md'), md.join('\n'))
  await writeFile(join(outDir, 'index.html'), buildHtmlReport(overall, byDataset, comparisons, pareto, filterPareto, calibrationSummary, runNames))

  console.log(md.join('\n'))
  console.log(`\nReport written to ${outDir}/summary.md and ${outDir}/index.html`)
}

if (import.meta.main) await main()
