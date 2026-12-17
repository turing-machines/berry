import {randomUUID} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {localCommands} from '../../../adapters/computer/command.ts'
import {externalStoragePath} from '../../../adapters/files/physical-path.ts'
import {openrouter} from '../../../adapters/models/openrouter/provider.ts'
import {Workspace} from '../../../adapters/workspace/workspace.ts'
import {LocalModels} from '../../../host/local-models.ts'
import {modelCatalog} from '../../../host/model-catalog.ts'
import {RuntimeHost} from '../../../host/runtime-host.ts'
import {workspaceTools} from '../../../host/workspace-tools.ts'
import {Logger} from '../../../utils/log.ts'

type Trial = Readonly<{workspace: string; logs: string; instruction: string; model: string; deadline: number}>

async function runTask(trial: Trial, signal: AbortSignal) {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const workspace = new Workspace(trial.workspace)
  const state = externalStoragePath(workspace.root, join(trial.logs, 'runtime.sqlite'))
  mkdirSync(trial.logs, {recursive: true})
  const preference = {provider: 'openrouter', model: trial.model}
  const selected = modelCatalog(preference.provider, openrouter, trial.model).candidates.find(item => item.kind === 'generation' && item.model === trial.model)
  if (!selected) throw new Error('Select an OpenRouter generation model')
  const started = Date.now()
  const log = new Logger({
    level: 'warn',
    timestamp: () => new Date().toISOString(),
    monotonic: () => performance.now(),
    sink: {write(record) {if (record.severityNumber >= 13) writeFileSync(process.stderr.fd, JSON.stringify(record) + '\n')}},
  })
  const custody = join(homedir(), '.berry-bench', 'custody')
  const host = await RuntimeHost.open({
    id: 'terminal-bench',
    stateDir: trial.logs,
    database: state,
    sessions: 1,
    models: new LocalModels(preference, log, custody),
    bindings: [
      ...localCommands(workspace, join(trial.logs, 'processes'), log).facilities.map(([, def]) => def),
      ...workspaceTools(workspace, log).map(([, def]) => def),
    ],
    log,
  }, signal)
  try {
    const pkgDir = join(root, 'bench/terminal-bench/fixtures/workspace')
    const run = await host.startPackageSession({kind: 'dir', path: pkgDir}, trial.instruction, {
      entry: 'workspace',
      persist: true,
      requestId: randomUUID(),
      signal,
    })
    writeFileSync(join(trial.logs, 'execution.json'), JSON.stringify({runtimeId: host.id, sessionId: run.sessionId}) + '\n')
    const summary = {sessionId: run.sessionId, outcome: await run.wait(), elapsed_ms: Date.now() - started}
    writeFileSync(join(trial.logs, 'summary.json'), JSON.stringify(summary) + '\n')
    return summary
  } finally {await host.close()}
}

if (import.meta.main) {
  const trial: Trial = JSON.parse(readFileSync(process.argv[2]!, 'utf8'))
  const stop = new AbortController(), interrupt = () => stop.abort()
  process.once('SIGTERM', interrupt)
  process.once('SIGINT', interrupt)
  try {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(Math.max(1, trial.deadline - Date.now()))])
    const summary = await runTask(trial, signal)
    writeFileSync(process.stdout.fd, JSON.stringify(summary.outcome) + '\n')
    if (summary.outcome?.status !== 'completed') process.exitCode = 1
  } catch (error) {
    writeFileSync(process.stderr.fd, String(error) + '\n')
    process.exitCode = 1
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
  }
}
