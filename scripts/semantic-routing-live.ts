import {guardWorkload} from './workload.ts'
import {runExperiment} from '../evals/runner.ts'
import {credentials} from '../evals/evidence.ts'

// This command and the general evaluation CLI run the same maintained scenario.
// No second classifier policy, fixture machine or unaccounted inference loop.
await guardWorkload()
if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
const scenario = 'evals/scenarios/routing-team.ts'
const result = await runExperiment({
  root: process.cwd(), scenario, hostSecrets: credentials(process.env),
  environment: {OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY},
  cases: ['start', 'amend'].map(phase => ({scenario, input: {agents: 10, phase, budgetUSD: '0.05'}})),
  onStart: directory => console.log(JSON.stringify({directory, status: 'preparing'})),
})
console.log(JSON.stringify({directory: result.directory, status: result.status, ...result.counts}))
process.exitCode = result.trials.length === 2 && result.trials.every(trial => trial.status === 'pass') ? 0 : 1
