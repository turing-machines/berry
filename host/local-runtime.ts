import type {History} from '../runtime/history/history.ts'
import {stat} from 'node:fs/promises'
import type {ModelKind} from '../runtime/models/kind.ts'
import {historyLimits} from './execution-limits.ts'
import {ExtensionScope} from './extension-scope.ts'
import {HostStorage} from './host-storage.ts'
import {ModelDefaults} from './model-defaults.ts'
import type {ModelChoice} from '../server/model-settings.ts'
import {join, resolve} from 'node:path'
import {archiveBindings} from '../adapters/archive/bindings.ts'
import {platformAudio} from '../adapters/audio/platform.ts'
import {pdfBindings} from '../adapters/pdf/bindings.ts'
import {localCommands} from '../adapters/computer/command.ts'
import {externalStoragePath} from '../adapters/files/physical-path.ts'
import {PublicHttp} from '../adapters/http/client.ts'
import {httpRequest} from '../adapters/http/request.ts'
import type {AudioResource} from '../adapters/realtime-audio/audio.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {transcriptionRequirement} from '../runtime/models/transcription.ts'
import type {Logger} from '../utils/log.ts'
import {localAudio, transcriptionFacility} from './audio-access.ts'
import {credentialFor} from './credential-access.ts'
import {Facilities} from './facilities.ts'
import {readHostConfiguration} from './host-configuration.ts'
import {localACP} from './local-acp.ts'
import {localSandbox} from './local-code.ts'
import {localMCP} from './local-mcp.ts'
import {LocalModels, runtimeModelDestinations} from './local-models.ts'
import type {OperatorCredentials} from './operator-credentials.ts'
import {operatorDirectory} from './operator-directory.ts'
import {packageLimits} from './package-limits.ts'
import {RuntimeHost} from './runtime-host.ts'
import {SessionTerminals} from './session-terminals.ts'
import {terminalOperations} from './terminal-operations.ts'
import {localProjects, localWorkspace, workspaceTools} from './workspace-tools.ts'

export type LocalRuntimeOptions = Readonly<{
  id: string
  stateDir: string
  database: string
  workspace?: string
  sessions?: number
  fullFacilities?: boolean
  log?: Logger
}>

export type OpenedLocalRuntime = Readonly<{
  host: RuntimeHost
  store: string
  custody: string
  models: LocalModels
  audio?: AudioResource
  terminals?: SessionTerminals
  project(path: string): Pick<Workspace, 'root' | 'version'>
  credentials: OperatorCredentials
  refreshModels(signal: AbortSignal): Promise<void>
  close(): Promise<void>
}>

// The profile lock excludes startup while a stopped runtime reads or changes its defaults.
export async function stoppedModelSettings(database: string, signal: AbortSignal, kind?: ModelKind, provider?: string, choice?: ModelChoice) {
  const {models} = await LocalModels.operator(signal)
  const settings = (history?: History) => new ModelDefaults(models, history).settings(signal, kind, provider, choice)
  const bytes = historyLimits(packageLimits.valueBytes).valueBytes
  if (!choice) {
    if (!await stat(database, {throwIfNoEntry: false})) return settings()
    return HostStorage.observeStopped(undefined, database, bytes, signal, settings)
  }
  const storage = new HostStorage(undefined, database, bytes)
  const scope = new ExtensionScope([storage])
  try {
    await scope.open(signal)
    return await settings(scope.get(storage))
  } finally {await scope.close()}
}

// Single SSOT owner for assembling a local RuntimeHost with workspace, process
// commands, LocalModels, co-owned PTY SessionTerminals, and optional MCP/ACP/Audio.
export async function openLocalRuntime(options: LocalRuntimeOptions, signal: AbortSignal): Promise<OpenedLocalRuntime> {
  signal.throwIfAborted()
  const custody = operatorDirectory()
  const workspace = options.fullFacilities
    ? await localWorkspace(options.stateDir, options.workspace)
    : new Workspace(resolve(options.workspace ?? process.cwd()))
  const store = options.fullFacilities
    ? externalStoragePath(workspace.root, resolve(options.database))
    : resolve(options.database)

  const media = new AsyncDisposableStack()

  try {
    const {models, vault, source: initialSource} = await LocalModels.operator(signal, {log: options.log, custody})
    const configuration = options.fullFacilities ? await readHostConfiguration(signal) : undefined
    const sandbox = options.fullFacilities ? localSandbox(configuration?.sandbox, workspace.root) : undefined
    const microphone = options.fullFacilities ? platformAudio(process.env) : undefined
    const mcp = options.fullFacilities
      ? await localMCP(process.env.BERRY_MCP_CONFIG, process.env, signal, custody, options.log, [], workspace.root, sandbox)
      : undefined
    const acp = options.fullFacilities
      ? await localACP(process.env.BERRY_ACP_CONFIG, custody, signal, options.log)
      : undefined

    let host!: RuntimeHost
    const projects = localProjects(workspace, options.stateDir, store, !!options.workspace || !!sandbox)
    media.defer(async () => {await projects.close()})
    const workspaceFor = async (session: string, sig: AbortSignal) => {
      const pin = await host.sessionWorkspace(session, sig)
      return pin ? projects.select(pin.root, pin.version) : workspace
    }
    const audio = options.fullFacilities
      ? localAudio(() => host.host.runtime, models, undefined, process.env.BERRY_TRANSCRIPTION, media, options.log)
      : undefined
    const transcriptionBinding = audio && process.env.BERRY_TRANSCRIPTION
      ? await audio.acquire(transcriptionRequirement, signal)
      : undefined
    const resolveSecret = async (name: string, destinations: readonly string[], sig: AbortSignal): Promise<string> => {
      for (const destination of destinations) {
        const entry = credentialFor(initialSource, name, destination)
        if (!entry) continue
        return typeof entry === 'string' ? entry : await entry.read(destination, sig)
      }
      const vars = await vault.environment(sig)
      if (typeof vars[name] === 'string' && vars[name]) return vars[name]!
      throw new Error('Secret "' + name + '" is unavailable')
    }
    const processSecrets = {
      version: 'local-operator',
      async use(name: string, destination: string) {
        return {value: await resolveSecret(name, [destination, 'process'], AbortSignal.timeout(30000))}
      },
    }
    const commands = localCommands(workspace, join(options.stateDir, 'processes'), options.log, sandbox, vault.environment, processSecrets, workspaceFor)
    const httpOp = httpRequest(new PublicHttp({allowLoopback: true}), {
      allowLoopback: true,
      resolveSecret: (name, origin, sig) => resolveSecret(name, ['http:' + origin, 'mcp:' + origin, origin], sig),
      ...(options.log ? {log: options.log} : {}),
    })
    const terminals = options.fullFacilities
      ? new SessionTerminals(commands.computer, join(options.stateDir, 'terminals'), 8, workspaceFor, options.log)
      : undefined
    const terminalOps = terminals
      ? terminalOperations({
        terminals: () => terminals,
        requireGrant: async () => {},
      })
      : []

    const projectFacilities = [...commands.facilities, ...workspaceTools(workspace, options.log, workspaceFor), ...terminalOps]
    const standard = Facilities.standard([
      ...archiveBindings(),
      ...pdfBindings(),
      ...(audio ? audio.facilities : []),
      ...(transcriptionBinding ? [transcriptionFacility(transcriptionBinding)] : []),
      ...projectFacilities,
      httpOp,
      ...(mcp ? mcp.facilities : []),
      ...(acp ? acp.facilities() : []),
    ], options.log)

    host = await RuntimeHost.open({
      application: commands.application,
      recorder: projects.recorder(new Set(projectFacilities.map(([, binding]) => binding.id)), !!sandbox),
      id: options.id,
      custody: options.id,
      stateDir: options.stateDir,
      database: store,
      sessions: options.sessions ?? Number.MAX_SAFE_INTEGER,
      limits: packageLimits,
      ...(configuration && {configuration}),
      models,
      bindings: standard.bindings,
      ...(terminals && {releaseSession: (id: string) => terminals.closeSessionPtys(id)}),
      extensions: [...(mcp ? [mcp] : []), ...(acp ? [acp] : []), ...(microphone ? [microphone] : [])],
      ...(options.log && {log: options.log}),
    }, signal)

    // Publish credential snapshots in mutation order, even if a previous read was slow.
    let refreshing = Promise.resolve()
    const refreshModels = (refreshSignal: AbortSignal) => {
      const next = refreshing.then(async () => {
        const source = await vault.open(refreshSignal, runtimeModelDestinations)
        refreshSignal.throwIfAborted()
        await models.refresh(source)
      })
      refreshing = next.catch(() => {})
      return next
    }

    return {
      host,
      store,
      custody,
      models,
      ...(audio && {audio: audio.channel}),
      ...(terminals && {terminals}),
      project(path) {
        const {root, version} = projects.select(path)
        return {root, version}
      },
      credentials: vault,
      refreshModels,
      async close() {
        try {await terminals?.close()} catch {}
        try {await host.close()}
        finally {
          await commands.computer.close().catch(() => {})
          await workspace.close().catch(() => {})
          await media.disposeAsync()
        }
      },
    }
  } catch (error) {
    await workspace.close().catch(() => {})
    await media.disposeAsync()
    throw error
  }
}
