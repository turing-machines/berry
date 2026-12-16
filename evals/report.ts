import type {Assessment} from './assessment.ts'
import type {ExperimentPlan} from './cases.ts'
import {addUSD} from '../utils/money.ts'
import type {TrialReport} from './trial.ts'

type MeasuredTrial = Pick<TrialReport, 'userLatency' | 'timedOut' | 'subjectSpend'> &
  Readonly<{caseIndex: number; variant: string; status: string; assessment?: Pick<Assessment, 'status' | 'grades' | 'charges'>}>

function evaluatorCost(charges: Assessment['charges'], missingAssessments: number) {
  const confirmedUSD = charges.reduce((sum, charge) => charge.usd === null ? sum : addUSD(sum, charge.usd), '0')
  const unpriced = charges.filter(charge => charge.usd === null).length
  return {requests: charges.length, confirmedUSD, unpriced, missingAssessments, totalUSD: unpriced || missingAssessments ? null : confirmedUSD}
}

function totalCost(agent: string | null, evaluator: string | null) {
  return agent === null || evaluator === null ? null : addUSD(agent, evaluator)
}

export function trialCost(trial: MeasuredTrial) {
  const charges = trial.assessment?.charges ?? [], missing = trial.assessment ? 0 : 1
  return {grader: evaluatorCost(charges.filter(charge => charge.role === 'grader'), missing).totalUSD,
    total: totalCost(trial.subjectSpend?.complete ? trial.subjectSpend.confirmedUSD : null, evaluatorCost(charges, missing).totalUSD)}
}

// All k draws succeed with probability C(successes,k)/C(attempts,k).
// Multiplying conditional probabilities avoids factorial overflow.
function allDraws(successes: number, attempts: number, k: number) {
  if (k > successes) return 0
  let probability = 1
  for (let i = 0; i < k; i++) probability *= (successes - i) / (attempts - i)
  return probability
}

export function summary({cases: planned, repetitions}: ExperimentPlan, trials: readonly MeasuredTrial[]) {
  const counts: Record<string, number> = {}
  for (const trial of trials) counts[trial.status] = (counts[trial.status] ?? 0) + 1
  const byCase = Map.groupBy(trials, trial => trial.caseIndex)
  const cases = planned.map(({scenario, inputHash}, index) => {
    const attempts = byCase.get(index) ?? []
    // A grader can pass on partial evidence before a supervisor detects a
    // broken trial. Such a pass cannot establish success. A witnessed
    // violation still stands when finalization also fails.
    const passed = attempts.filter(trial => trial.status === 'pass').length
    const failed = attempts.filter(trial => trial.assessment?.status === 'fail').length
    const assessable = passed + failed
    const variants = new Set(attempts.map(trial => trial.variant))
    const complete = assessable === repetitions && attempts.length === repetitions && variants.size === 1
    const reliability = complete ? Array.from({length: repetitions}, (_, i) => ({
      k: i + 1, allPass: allDraws(passed, repetitions, i + 1), anyPass: 1 - allDraws(failed, repetitions, i + 1),
    })) : null
    // An unassessed repetition has no recorded rubric. Keep its eligibility
    // unknown instead of counting its requirements as satisfied or violated.
    const required = attempts.flatMap(trial => trial.assessment?.grades.filter(grade => grade.required) ?? [])
    const fulfilled = required.filter(grade => grade.status === 'pass').length
    const violated = required.filter(grade => grade.status === 'fail').length
    const requirements = {observed: required.length, fulfilled, violated, unresolved: required.length - fulfilled - violated,
      repetitionsWithoutAssessment: repetitions - attempts.filter(trial => trial.assessment).length}
    // Compare the same named user action within a case. Failed waits describe
    // time until failure and never enter the mean for delivered results.
    const steps = Map.groupBy(attempts.flatMap(trial => trial.userLatency ?? []), step => step.name)
    const userLatency = Array.from(steps, ([name, observations]) => {
      const delivered = observations.filter(step => step.status === 'done')
      return {name, delivered: delivered.length, failed: observations.length - delivered.length,
        meanMs: delivered.length ? delivered.reduce((sum, step) => sum + step.durationMs, 0) / delivered.length : null}
    }).sort((a, b) => a.name.localeCompare(b.name))
    return {scenario, inputHash, attempted: attempts.length, passed, failed, requirements, reliability, userLatency,
      timedOut: attempts.filter(trial => trial.timedOut).length}
  })
  const requested = planned.length * repetitions
  const passed = cases.reduce((sum, item) => sum + item.passed, 0)
  const assessable = cases.reduce((sum, item) => sum + item.passed + item.failed, 0)
  const charges = trials.flatMap(trial => trial.assessment?.charges ?? [])
  const missingAssessments = trials.filter(trial => !trial.assessment).length
  const evaluatorSpend = evaluatorCost(charges, missingAssessments)
  const subjectUSD = trials.reduce((sum, trial) => addUSD(sum, trial.subjectSpend?.confirmedUSD ?? '0'), '0')
  const incomplete = trials.filter(trial => !trial.subjectSpend?.complete).length
  const subjectSpend = {confirmedUSD: subjectUSD, incompleteTrials: incomplete, totalUSD: incomplete ? null : subjectUSD,
    confirmedSuccesses: passed, meanUSDPerSuccess: incomplete || !passed ? null : Number(subjectUSD) / passed}
  return {requested, repetitions, attempted: trials.length, counts, cases, assessable, evaluatorSpend, subjectSpend, totalUSD: totalCost(subjectSpend.totalUSD, evaluatorSpend.totalUSD),
    completionRate: (counts.pass ?? 0) / requested, assessmentCoverage: assessable / requested,
    assessedSuccessRate: assessable ? passed / assessable : null}
}
