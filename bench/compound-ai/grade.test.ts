import assert from 'node:assert/strict'
import test from 'node:test'
import {auroc, calibrationBins, computeUsd, gradeQa, mcnemarExact, normalizeQaText, pairedBootstrapCI, paretoSweep} from './grade.ts'

test('QA text normalization and EM/F1 grading match SQuAD/HotpotQA standard', () => {
  assert.equal(normalizeQaText('The Monkey Talks!'), 'monkey talks')
  assert.deepEqual(gradeQa('The Monkey Talks.', ['Monkey Talks']), {em: 1, f1: 1})
  // Yes/No strictness: no partial token F1 credit when gold is yes/no.
  assert.deepEqual(gradeQa('yes probably', ['yes']), {em: 0, f1: 0})
  assert.deepEqual(gradeQa('Yes.', ['yes']), {em: 1, f1: 1})
  // Partial overlap F1: 2 * 2 / (3 + 2) = 0.8
  const partial = gradeQa('New York City', ['New York'])
  assert.equal(partial.em, 0)
  assert.ok(Math.abs(partial.f1 - 0.8) < 1e-9)
})

test('OpenAI API-equivalent cost calculation handles standard (<272K) and long-context (>=272K) tiers without double-charging cache', () => {
  // Standard (<272K): 100k input (40k cached, 60k uncached), 20k output on gpt-6.2-sol ($2 / $0.20 / $10)
  // Expected: 0.06 * 2 + 0.04 * 0.2 + 0.02 * 10 = 0.12 + 0.008 + 0.2 = 0.328
  const stdSol = computeUsd('gpt-6.2-sol', {inputTokens: 100_000, cachedTokens: 40_000, outputTokens: 20_000})
  assert.ok(stdSol !== null && Math.abs(stdSol - 0.328) < 1e-9)
  // Standard (<272K) on gpt-6-luna ($0.10 / $0.01 / $0.50) = exactly 20x cheaper = 0.0164
  const stdLuna = computeUsd('gpt-6-luna', {inputTokens: 100_000, cachedTokens: 40_000, outputTokens: 20_000})
  assert.ok(stdLuna !== null && Math.abs(stdLuna - 0.0164) < 1e-9)
  // Long-context (>=272K): 400k input (100k cached, 300k uncached), 10k output on gpt-6.2-sol ($4 / $0.40 / $15)
  // Expected: 0.3 * 4 + 0.1 * 0.4 + 0.01 * 15 = 1.2 + 0.04 + 0.15 = 1.39
  const longSol = computeUsd('gpt-6.2-sol', {inputTokens: 400_000, cachedTokens: 100_000, outputTokens: 10_000})
  assert.ok(longSol !== null && Math.abs(longSol - 1.39) < 1e-9)
  // Long-context (>=272K) on gpt-6-luna ($0.20 / $0.02 / $0.75) = 0.3*0.2 + 0.1*0.02 + 0.01*0.75 = 0.0695
  const longLuna = computeUsd('gpt-6-luna', {inputTokens: 400_000, cachedTokens: 100_000, outputTokens: 10_000})
  assert.ok(longLuna !== null && Math.abs(longLuna - 0.0695) < 1e-9)
  assert.equal(computeUsd('unknown-model', {inputTokens: 100, cachedTokens: 0, outputTokens: 10}), null)
})

test('AUROC and ECE calibration metrics handle separation, ties, and perfect calibration', () => {
  assert.equal(auroc([
    {score: 0.9, correct: 1},
    {score: 0.8, correct: 1},
    {score: 0.2, correct: 0},
    {score: 0.1, correct: 0},
  ]), 1)
  assert.equal(auroc([
    {score: 0.5, correct: 1},
    {score: 0.5, correct: 0},
  ]), 0.5)
  const {ece} = calibrationBins([
    {score: 0.95, correct: 1},
    {score: 0.05, correct: 0},
  ], 10)
  assert.ok(ece !== null && Math.abs(ece - 0.05) < 1e-9)
})

test('Exact paired McNemar and deterministic bootstrap CI behave accurately', () => {
  assert.equal(mcnemarExact(0, 0), 1)
  assert.equal(mcnemarExact(5, 5), 1)
  // 10 vs 0 -> 2 * (0.5^10) = 2 / 1024 = 0.001953125
  assert.ok(Math.abs(mcnemarExact(10, 0) - 2 / 1024) < 1e-12)
  const ci1 = pairedBootstrapCI([1, 1, 0, 1, 1])
  const ci2 = pairedBootstrapCI([1, 1, 0, 1, 1])
  assert.deepEqual(ci1, ci2)
  assert.ok(ci1 !== null && ci1.mean === 0.8 && ci1.low <= ci1.mean && ci1.high >= ci1.mean)
})

test('Pareto threshold sweep interpolates cleanly from all-fast (tau=0) to all-escalated (tau=1.01)', () => {
  const sweep = paretoSweep([
    {confidence: 0.95, fastEm: 1, fastF1: 1, fastUsd: 0.001, fastMs: 1000, frontierEm: 1, frontierF1: 1, frontierUsd: 0.02, frontierMs: 5000},
    {confidence: 0.20, fastEm: 0, fastF1: 0, fastUsd: 0.001, fastMs: 1000, frontierEm: 1, frontierF1: 1, frontierUsd: 0.02, frontierMs: 5000},
  ], [0, 0.5, 1.01])
  assert.equal(sweep[0]!.escalationRate, 0)
  assert.equal(sweep[0]!.em, 0.5)
  assert.equal(sweep[1]!.escalationRate, 0.5)
  assert.equal(sweep[1]!.em, 1)
  assert.ok(Math.abs(sweep[1]!.meanUsd - 0.011) < 1e-9)
  assert.equal(sweep[2]!.escalationRate, 1)
  assert.equal(sweep[2]!.em, 1)
})
