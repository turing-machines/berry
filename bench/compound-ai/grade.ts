// Deterministic QA grading, API-equivalent pricing, calibration (AUROC/ECE),
// paired statistical tests, and Pareto threshold sweep math.

export type LongContextTier = Readonly<{
  minInputTokens: number
  inputPerMillion: number
  cachedInputPerMillion: number
  outputPerMillion: number
}>

export type ModelRate = Readonly<{
  inputPerMillion: number
  cachedInputPerMillion: number
  outputPerMillion: number
  longContext?: LongContextTier
  source: string
}>

// Single SSOT for OpenAI Standard API list prices (standard <272K and long-context >=272K tiers, observed 2026-12-18).
// Used solely to compute API-equivalent USD for OpenAI tokens measured on ChatGPT OAuth sessions;
// OpenRouter Jev calls use actual billed USD directly from Berry's openModelAllowance receipts.
const solLongContext: LongContextTier = Object.freeze({
  minInputTokens: 272_000,
  inputPerMillion: 4.00,
  cachedInputPerMillion: 0.40,
  outputPerMillion: 15.00,
})

const lunaLongContext: LongContextTier = Object.freeze({
  minInputTokens: 272_000,
  inputPerMillion: 0.20,
  cachedInputPerMillion: 0.02,
  outputPerMillion: 0.75,
})

export const openAIListRates: Readonly<Record<string, ModelRate>> = Object.freeze({
  'gpt-6-luna': Object.freeze({
    inputPerMillion: 0.10,
    cachedInputPerMillion: 0.01,
    outputPerMillion: 0.50,
    longContext: lunaLongContext,
    source: 'OpenAI API standard + >=272K long-context pricing (2026-12-18)',
  }),
  'gpt-6.2-sol': Object.freeze({
    inputPerMillion: 2.00,
    cachedInputPerMillion: 0.20,
    outputPerMillion: 10.00,
    longContext: solLongContext,
    source: 'OpenAI API standard + >=272K long-context pricing (2026-12-18)',
  }),
  'gpt-6.1-sol': Object.freeze({
    inputPerMillion: 2.00,
    cachedInputPerMillion: 0.20,
    outputPerMillion: 10.00,
    longContext: solLongContext,
    source: 'OpenAI API standard + >=272K long-context pricing (2026-12-18)',
  }),
  'gpt-6-sol': Object.freeze({
    inputPerMillion: 2.00,
    cachedInputPerMillion: 0.20,
    outputPerMillion: 10.00,
    longContext: solLongContext,
    source: 'OpenAI API standard + >=272K long-context pricing (2026-12-18)',
  }),
})

export const openRouterFallbackRates: Readonly<Record<string, ModelRate>> = Object.freeze({
  'typesafe/jev-1.14': Object.freeze({
    inputPerMillion: 0.042,
    cachedInputPerMillion: 0.042,
    outputPerMillion: 0,
    source: 'adapters/models/openrouter/models.yaml (typesafe/jev-1.14)',
  }),
})

export type TokenCounts = Readonly<{
  inputTokens: number
  cachedTokens: number
  outputTokens: number
}>

export function computeUsd(model: string, tokens: TokenCounts): number | null {
  const rate = openAIListRates[model] ?? openRouterFallbackRates[model]
  if (!rate) return null
  const active = rate.longContext && tokens.inputTokens >= rate.longContext.minInputTokens ? rate.longContext : rate
  const uncached = Math.max(0, tokens.inputTokens - tokens.cachedTokens)
  const cached = Math.min(tokens.inputTokens, Math.max(0, tokens.cachedTokens))
  const output = Math.max(0, tokens.outputTokens)
  return (
    uncached * active.inputPerMillion
    + cached * active.cachedInputPerMillion
    + output * active.outputPerMillion
  ) / 1_000_000
}

// Exact SQuAD / HotpotQA / 2WikiMultiHopQA / MuSiQue text normalization.
const asciiPunctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g

export function normalizeQaText(value: string): string {
  const stripped = value.toLowerCase().replace(asciiPunctuation, '')
  return stripped.replace(/\b(a|an|the)\b/g, ' ').trim().replace(/\s+/g, ' ')
}

export type QaScore = Readonly<{em: 0 | 1; f1: number}>

export function gradeQa(answer: string, references: readonly string[]): QaScore {
  const text = normalizeQaText(answer)
  const targets = references.map(normalizeQaText)
  const em: 0 | 1 = text.length > 0 && targets.includes(text) ? 1 : 0
  let bestF1 = 0
  const yesNo = new Set(['yes', 'no', 'noanswer'])
  for (const target of targets) {
    if (text !== target && (yesNo.has(text) || yesNo.has(target))) continue
    const a = text ? text.split(' ') : []
    const b = target ? target.split(' ') : []
    if (!a.length || !b.length) continue
    const counts = new Map<string, number>()
    for (const token of a) counts.set(token, (counts.get(token) ?? 0) + 1)
    let common = 0
    for (const token of b) {
      const remaining = counts.get(token) ?? 0
      if (remaining > 0) {
        common++
        counts.set(token, remaining - 1)
      }
    }
    if (common > 0) {
      bestF1 = Math.max(bestF1, (2 * common) / (a.length + b.length))
    }
  }
  return {em, f1: bestF1}
}

export type CalibrationPoint = Readonly<{score: number; correct: 0 | 1}>

// Exact Mann-Whitney U AUROC with tie handling (0.5 per tie).
export function auroc(points: readonly CalibrationPoint[]): number | null {
  const pos = points.filter(p => p.correct === 1).map(p => p.score)
  const neg = points.filter(p => p.correct === 0).map(p => p.score)
  if (!pos.length || !neg.length) return null
  let wins = 0
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins += 1
      else if (p === n) wins += 0.5
    }
  }
  return wins / (pos.length * neg.length)
}

export type CalibrationBin = Readonly<{
  lower: number
  upper: number
  count: number
  meanScore: number
  accuracy: number
}>

export function calibrationBins(points: readonly CalibrationPoint[], binCount = 10): Readonly<{ece: number | null; bins: readonly CalibrationBin[]}> {
  if (!points.length) return {ece: null, bins: []}
  const bins: CalibrationBin[] = []
  let ece = 0
  for (let b = 0; b < binCount; b++) {
    const lower = b / binCount
    const upper = (b + 1) / binCount
    const slice = points.filter(p => (b === binCount - 1 ? p.score >= lower && p.score <= upper : p.score >= lower && p.score < upper))
    if (!slice.length) {
      bins.push({lower, upper, count: 0, meanScore: (lower + upper) / 2, accuracy: 0})
      continue
    }
    const meanScore = slice.reduce((s, p) => s + p.score, 0) / slice.length
    const accuracy = slice.reduce((s, p) => s + p.correct, 0) / slice.length
    ece += (slice.length / points.length) * Math.abs(accuracy - meanScore)
    bins.push({lower, upper, count: slice.length, meanScore, accuracy})
  }
  return {ece, bins}
}

function logFactorial(n: number): number {
  let sum = 0
  for (let i = 2; i <= n; i++) sum += Math.log(i)
  return sum
}

// Exact two-sided McNemar test on paired binary outcomes.
export function mcnemarExact(aWins: number, bWins: number): number {
  const n = aWins + bWins
  if (n === 0) return 1
  const k = Math.min(aWins, bWins)
  const logN = logFactorial(n)
  const logHalfN = n * Math.log(0.5)
  let tail = 0
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logN - logFactorial(i) - logFactorial(n - i) + logHalfN)
  }
  return Math.min(1, 2 * tail)
}

export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = (sorted.length - 1) * p
  const lo = Math.floor(index)
  const hi = Math.ceil(index)
  if (lo === hi) return sorted[lo]!
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (index - lo)
}

export function mean(values: readonly number[]): number | null {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

// Deterministic seeded paired bootstrap 95% confidence interval for mean(a[i] - b[i]).
export function pairedBootstrapCI(diffs: readonly number[], samples = 2000, seed = 20261218): Readonly<{mean: number; low: number; high: number}> | null {
  const n = diffs.length
  if (!n) return null
  let state = seed >>> 0
  const next = () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
  const means: number[] = []
  for (let s = 0; s < samples; s++) {
    let total = 0
    for (let i = 0; i < n; i++) total += diffs[Math.floor(next() * n)]!
    means.push(total / n)
  }
  means.sort((a, b) => a - b)
  return {
    mean: diffs.reduce((a, b) => a + b, 0) / n,
    low: means[Math.floor(0.025 * samples)]!,
    high: means[Math.floor(0.975 * samples)]!,
  }
}

export type PairedCascadeSample = Readonly<{
  confidence: number
  fastEm: 0 | 1
  fastF1: number
  fastUsd: number
  fastMs: number
  frontierEm: 0 | 1
  frontierF1: number
  frontierUsd: number
  frontierMs: number
}>

export type ParetoPoint = Readonly<{
  tau: number
  escalationRate: number
  em: number
  f1: number
  meanUsd: number
  meanMs: number
  medianMs: number
}>

// Offline Pareto frontier sweep using paired (fast-jev-stop, frontier-self-stop) trials.
// When escalated (confidence < tau), pays fast draft + frontier run (conservative upper bound on
// cascade cost/latency since live warm-started cascade reuses gathered passages).
export function paretoSweep(samples: readonly PairedCascadeSample[], thresholds: readonly number[]): ParetoPoint[] {
  if (!samples.length) return []
  return thresholds.map(tau => {
    let escalated = 0
    let emSum = 0
    let f1Sum = 0
    let usdSum = 0
    const msList: number[] = []
    for (const s of samples) {
      const escalate = s.confidence < tau
      if (escalate) {
        escalated++
        emSum += s.frontierEm
        f1Sum += s.frontierF1
        usdSum += s.fastUsd + s.frontierUsd
        msList.push(s.fastMs + s.frontierMs)
      } else {
        emSum += s.fastEm
        f1Sum += s.fastF1
        usdSum += s.fastUsd
        msList.push(s.fastMs)
      }
    }
    return {
      tau,
      escalationRate: escalated / samples.length,
      em: emSum / samples.length,
      f1: f1Sum / samples.length,
      meanUsd: usdSum / samples.length,
      meanMs: msList.reduce((a, b) => a + b, 0) / samples.length,
      medianMs: percentile(msList, 0.5) ?? 0,
    }
  })
}
