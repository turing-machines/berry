import {join} from 'node:path'
import {digest} from './evidence.ts'
import {scenarioInput} from './scenario.ts'
import {summary} from './report.ts'
import type {Snapshot} from './source.ts'
import type {EvaluationCase} from './suite-schema.ts'
import {runTrial, type RunOptions, type TrialOptions, type TrialReport} from './trial.ts'

export function experimentPlan(cases: readonly EvaluationCase[], repetitions: number) {
  if (!cases.length || !Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions * cases.length > 100)
    throw new Error('An experiment requires between 1 and 100 trials')
  return {repetitions, cases: cases.map(item => {
    const input = scenarioInput(item.input)
    return {scenario: item.scenario, input, inputHash: digest(JSON.stringify(input))}
  })}
}

export type ExperimentPlan = ReturnType<typeof experimentPlan>
export type CaseResult = TrialReport & {directory: string; scenario: string; caseIndex: number; repetition: number}
export type CaseStart = {type: 'start'; caseIndex: number; repetition: number; finished: number; queued: number}

// Package and repository experiments differ in preparation. They share trial
// scheduling, cancellation, retention of failures and the verdict denominator.
export async function runCases(source: Snapshot, directory: string, plan: ExperimentPlan,
  options: Pick<RunOptions, 'signal'> & {stopOnFailure?: boolean; beforeTrial?: (remaining: number) => Promise<void>},
  prepare: (item: ExperimentPlan['cases'][number], start: CaseStart) => Promise<TrialOptions> | TrialOptions,
  persist: (state: {status: string; active?: string; trials: readonly CaseResult[]} & ReturnType<typeof summary>) => Promise<void>,
  settled?: (trial: CaseResult) => void) {
  // Active and paused transitions share the same settled results until the next trial completes.
  const snapshot = (trials: readonly CaseResult[]) => ({...summary(plan, trials), trials})
  let completed = snapshot([])
  await persist({status: 'running', ...completed})
  const eligible = new Map(plan.cases.entries())
  trialsLoop: for (let repetition = 1; repetition <= plan.repetitions; repetition++) {
    let leftInRound = eligible.size
    for (const [caseIndex, item] of eligible) {
      if (options.signal?.aborted) break trialsLoop
      const queued = --leftInRound + (plan.repetitions - repetition) * eligible.size
      // A pause fences the next admission. The accepted trial settles and retains its original result.
      await options.beforeTrial?.(queued + 1)
      if (options.signal?.aborted) break trialsLoop
      const path = 'trials/' + String(completed.attempted + 1).padStart(3, '0')
      const trial = await prepare(item, {type: 'start', caseIndex, repetition, finished: completed.attempted, queued})
      await persist({status: 'running', active: path, ...completed})
      const result = await runTrial(source, join(directory, path), trial)
      const entry = {...result, directory: path, scenario: item.scenario, caseIndex, repetition}
      completed = snapshot([...completed.trials, entry])
      await persist({status: 'running', ...completed})
      settled?.(entry)
      if (result.status === 'error' || result.status === 'interrupted' || options.stopOnFailure && result.status !== 'pass') eligible.delete(caseIndex)
    }
  }
  const status = options.signal?.aborted ? 'interrupted' : completed.counts.pass === completed.requested ? 'pass' : 'fail'
  const result = {status, ...completed}
  await persist(result)
  return result
}
