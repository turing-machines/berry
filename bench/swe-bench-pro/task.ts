import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Computer} from '../../adapters/computer/computer.ts'
import {computerCommands} from '../../adapters/computer/command.ts'
import {HostBridge} from '../../adapters/computer/host-bridge.ts'
import {HostProcess} from '../../adapters/computer/host-process.ts'
import {pdfBindings} from '../../adapters/pdf/bindings.ts'
import {systemEnvironment} from '../../adapters/secrets/environment.ts'
import {Workspace} from '../../adapters/workspace/workspace.ts'
import {Facilities} from '../../host/facilities.ts'
import {LocalModels, runtimeModelDestinations} from '../../host/local-models.ts'
import {OperatorCredentials} from '../../host/operator-credentials.ts'
import {RuntimeHost} from '../../host/runtime-host.ts'
import {SessionTerminals} from '../../host/session-terminals.ts'
import {terminalOperations} from '../../host/terminal-operations.ts'
import {workspaceTools} from '../../host/workspace-tools.ts'
import {Logger} from '../../utils/log.ts'

// The model connection stays in the host. The task owns one offline container
// for every command and terminal, with the same checkout as the file tools.
class TaskComputer extends Computer {
  readonly sandboxed = true
  readonly runtime = 'node'
  readonly interfaces = [{name: 'berry.process', version: 1}]
  readonly version: string
  readonly #workspace: Workspace
  readonly #bridge: HostBridge

  constructor(workspace: Workspace, container: string, helper: string, log: Logger) {
    super({package: 'swe-bench-pro', id: 'computer', identity: 'sha256:' + container})
    this.version = this.identity
    this.#workspace = workspace
    this.#bridge = new HostBridge({command: 'docker',
      args: ['exec', '-i', '--workdir', workspace.root, container, join(helper, 'ld-linux-x86-64.so.2'),
        '--library-path', helper, join(helper, 'berry-node'), join(helper, 'host-worker.ts')],
      environment: systemEnvironment(process.env, ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'HOME'])}, log)
  }

  async connect(signal: AbortSignal) {
    await this.#bridge.request({action: 'configure', package: this.package, guest: true,
      directory: '/tmp/berry-processes', workspace: this.#workspace.root}, signal, 35000)
  }
  directory(path: string) {return this.#workspace.directory(path)}
  async close() {
    try {await this.closeCommands()} finally {await this.#bridge.close()}
  }

  async start(...[launch, added = [], emit, signal = AbortSignal.timeout(35000)]: Parameters<Computer['start']>) {
    this.requireOpen()
    // SessionTerminals supplies the local account's PATH and HOME. An
    // interactive shell must inherit the task image's own environment.
    return HostProcess.open(this.#bridge, {action: 'start', call: crypto.randomUUID(), launch,
      environment: launch.terminal ? [] : added}, signal, undefined, emit)
  }
}

async function run() {
  const [logs, workspacePath, container, helper, model, effort, timeout] = process.argv.slice(2)
  if (!logs || !workspacePath || !container || !helper || !model || !effort || !timeout) throw new Error('Missing trial configuration')
  const signal = AbortSignal.timeout(Number(timeout) * 1000)
  const log = new Logger({level: 'debug', monotonic: () => performance.now(), timestamp: () => new Date().toISOString(),
    sink: {write(record) {writeFileSync(process.stderr.fd, JSON.stringify(record) + '\n')}}})
  const source = await new OperatorCredentials().open(signal, runtimeModelDestinations)
  const models = new LocalModels(undefined, log, logs, {OPENAI_API_KEY: source.OPENAI_API_KEY})
  const workspace = new Workspace(workspacePath)
  const computer = new TaskComputer(workspace, container, helper, log)
  const terminals = new SessionTerminals(computer, join(logs, 'terminals'), 8, async () => workspace, log)
  const resources = new AsyncDisposableStack()
  resources.defer(() => workspace.close())
  resources.defer(() => computer.close())
  resources.defer(() => terminals.close())
  try {
    await computer.connect(signal)
    // Preserve the package's tool contracts, with no network executors.
    const network = Facilities.standard([]).bindings.filter(binding => binding.id !== 'files.read')
      .map(binding => ({...binding, description: 'Network access is disabled for this task.',
        executor: {async execute() {return {status: 'failed' as const, value: 'Network access is disabled for this task.'}}}}))
    const local = new Facilities([...computerCommands(computer, log).facilities, ...workspaceTools(workspace, log),
      ...pdfBindings(), ...terminalOperations({terminals: () => terminals, async requireGrant() {}})])
    const host = await RuntimeHost.open({id: 'swe-bench-pro', stateDir: logs, database: join(logs, 'runtime.sqlite'),
      sessions: 1, models, bindings: [...local.bindings, ...network], log}, signal)
    resources.defer(() => host.close())
    const session = await host.startPackageSession({kind: 'dir', path: fileURLToPath(new URL('../../agents/code', import.meta.url))},
      readFileSync(join(logs, 'instruction.md'), 'utf8'), {persist: true, signal, models: {default: {provider: 'openai', model, config: {effort}}}})
    writeFileSync(join(logs, 'execution.json'), JSON.stringify({runtimeId: host.id, sessionId: session.sessionId}) + '\n')
    const outcome = await session.wait()
    writeFileSync(join(logs, 'outcome.json'), JSON.stringify(outcome) + '\n')
    if (outcome.status !== 'completed') process.exitCode = 1
  } finally {await resources.disposeAsync()}
}

await run()
