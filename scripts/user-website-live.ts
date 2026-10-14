import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {runExperiment} from '../evals/runner.ts'
import {credentials} from '../evals/evidence.ts'

// The outer, current host workload owner admits this command. Provider access
// stays in evaluator environment, outside source, case input and model prompts.
const [privatePath, inputPath, directory, desktopDirectory] = process.argv.slice(2)
if (!privatePath || !inputPath || !directory || !desktopDirectory) throw new Error('Select private access, case, output and exact packaged artifact')
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const secret = JSON.parse(await readFile(privatePath, 'utf8')) as {HIGGSFIELD_EVALUATION_GRANT: string}
const grant = JSON.parse(secret.HIGGSFIELD_EVALUATION_GRANT)
if (grant.tokens.refresh_token || grant.expiresAt <= Date.now() + 2400000) throw new Error('Finite live access expires too soon; original owner must refresh it')
if (!process.env.OPENROUTER_API_KEY) throw new Error('Configured live model credential is missing')
const result = await runExperiment({root: process.cwd(), scenario: 'evals/scenarios/user-website-live.ts',
  executionProfile: {budgetUSD: '5'},
  directory: resolve(directory), input: JSON.parse(await readFile(inputPath, 'utf8')),
  environment: {OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY, HIGGSFIELD_EVALUATION_GRANT: secret.HIGGSFIELD_EVALUATION_GRANT},
  hostSecrets: [...credentials(process.env), secret.HIGGSFIELD_EVALUATION_GRANT, grant.tokens.access_token],
  desktop: {directory: resolve(desktopDirectory), node: '/mnt/c/Berry/resources/runtime/node/node.exe'},
  onStart: path => console.log(JSON.stringify({phase: 'started', directory: path})),
})
console.log(JSON.stringify({directory: result.directory, status: result.status, counts: result.counts}))
process.exitCode = result.status === 'pass' ? 0 : 1
