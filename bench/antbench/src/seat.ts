import {randomUUID} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {localCommands} from '../../../adapters/computer/command.ts'
import {externalStoragePath} from '../../../adapters/files/physical-path.ts'
import {Workspace} from '../../../adapters/workspace/workspace.ts'
import {LocalModels} from '../../../host/local-models.ts'
import {RuntimeHost} from '../../../host/runtime-host.ts'
import {workspaceTools} from '../../../host/workspace-tools.ts'
import {Logger} from '../../../utils/log.ts'

// One seat's whole run inside its sandbox: a single session of the seat
// package. The launcher owns the world, the seat's credential and the report.
type Seat = Readonly<{workspace: string; logs: string; provider: string; model: string; deadline: number; input: Readonly<Record<string, unknown>>}>

async function play(seat: Seat, signal: AbortSignal) {
  const workspace = new Workspace(seat.workspace)
  mkdirSync(seat.logs, {recursive: true})
  const log = new Logger({
    level: 'warn',
    timestamp: () => new Date().toISOString(),
    monotonic: () => performance.now(),
    sink: {write(record) {if (record.severityNumber >= 13) writeFileSync(process.stderr.fd, JSON.stringify(record) + '\n')}},
  })
  const host = await RuntimeHost.open({
    id: 'antbench',
    stateDir: seat.logs,
    database: externalStoragePath(workspace.root, join(seat.logs, 'runtime.sqlite')),
    sessions: 1,
    models: new LocalModels({provider: seat.provider, model: seat.model}, log, join(homedir(), '.berry-bench', 'custody')),
    bindings: [
      ...localCommands(workspace, join(seat.logs, 'processes'), log).facilities.map(([, def]) => def),
      ...workspaceTools(workspace, log).map(([, def]) => def),
    ],
    log,
  }, signal)
  try {
    const run = await host.startPackageSession({kind: 'dir', path: fileURLToPath(new URL('../agent', import.meta.url))},
      seat.input as never, {persist: true, requestId: randomUUID(), signal})
    writeFileSync(join(seat.logs, 'execution.json'), JSON.stringify({sessionId: run.sessionId}) + '\n')
    return {sessionId: run.sessionId, outcome: await run.wait()}
  } finally {await host.close()}
}

if (import.meta.main) {
  const seat: Seat = JSON.parse(readFileSync(process.argv[2]!, 'utf8'))
  const startedAt = Date.now()
  const stop = new AbortController(), interrupt = () => stop.abort()
  process.once('SIGTERM', interrupt)
  process.once('SIGINT', interrupt)
  const summary = (value: object) => writeFileSync(join(seat.logs, 'summary.json'), JSON.stringify({startedAt, endedAt: Date.now(), ...value}) + '\n')
  try {
    const result = await play(seat, AbortSignal.any([stop.signal, AbortSignal.timeout(Math.max(1, seat.deadline - Date.now()))]))
    summary(result)
    if (result.outcome?.status !== 'completed') process.exitCode = 1
  } catch (error) {
    // The message can quote model output; the report keeps the class only.
    summary({error: error instanceof Error ? error.name : 'Error'})
    writeFileSync(process.stderr.fd, String(error) + '\n')
    process.exitCode = 1
  }
}
