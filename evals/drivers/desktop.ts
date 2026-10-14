import {mkdir, readFile, rm, copyFile} from 'node:fs/promises'
import {join, resolve, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import type {TrialContext} from '../scenario.ts'
import {writeJson, EvidenceReader} from '../evidence.ts'
import {sourcePath} from '../snapshot.ts'
import {ProcessDriver} from './process.ts'
import {windowsPath, hostPath, windowsArgument, retainDesktop, type DesktopRuntime} from '../windows/platform.ts'
import {collectLogs} from '../diagnostics.ts'

// A session that ends without sealing, after an interruption or a crash, exported
// no History. Retain the isolated owner's durable files themselves so that the
// trajectory stays recoverable. They are private state, not a validated export:
// the unsealed gap stays recorded and no grade may treat them as History evidence.
export async function retainUnsealedState(directory: string, evidence: Pick<TrialContext['evidence'], 'save'>): Promise<readonly string[]> {
  const retained: string[] = []
  for (const name of ['machine.sqlite', 'machine.sqlite-journal']) {
    const bytes = await readFile(join(directory, 'profile', 'machine', name)).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!bytes) continue
    await evidence.save('desktop/unsealed/' + name, bytes, 'application/octet-stream')
    retained.push(name)
  }
  return retained
}

export async function collectDesktopEvidence(directory: string, destination: Pick<TrialContext['evidence'], 'save' | 'gap'>): Promise<void> {
  try {
    const evidence = await EvidenceReader.open(join(directory, 'evidence'))
    if (!evidence.index.sealed) await destination.gap('Desktop evidence was not sealed')
    for (const gap of evidence.index.gaps) await destination.gap('Desktop: ' + gap)
    for (const entry of evidence.index.entries) await destination.save('desktop/' + entry.name, evidence.stream(entry.name), entry.mediaType)
    // A sealed evidence index can still contain a failed History export. Retain
    // the original durable files for diagnosis without manufacturing a History
    // receipt or changing the original failed trial's grade.
    if (!evidence.index.sealed || !evidence.index.entries.some(entry => entry.name === 'history.bundle'))
      await retainUnsealedState(directory, destination)
  } finally {
    // The Windows job has exited: collect even if readiness, the journey or
    // finalization failed. Final runtime/shell records and crash tails survive.
    for (const [name, path] of [['desktop', 'logs/desktop.jsonl'], ['runtime', 'machine/logs/runtime.jsonl'], ['observer', 'logs/observer.jsonl']])
      await collectLogs(destination, join(directory, 'profile', path!), `desktop/logs/${name}.jsonl`, false)
  }
}

export class DesktopDriver {
  readonly origin: string
  readonly #process: ProcessDriver
  readonly #directory: string
  readonly #context: TrialContext
  private constructor(context: TrialContext, directory: string, process: ProcessDriver, origin: string) {
    this.#context = context; this.#directory = directory; this.#process = process; this.origin = origin
  }
  static async open(context: TrialContext, options: {credentials?: readonly string[]; observerCredentials?: readonly string[]; previous?: DesktopRuntime; assembly?: {path: string; budgetUSD: string}; nativeHome?: string; account?: 'external'} = {}) {
    if (!context.desktop) throw new Error('Desktop scenario requires --desktop and a completed Windows distribution')
    if (options.nativeHome !== undefined && !/^[a-zA-Z]:\\/.test(options.nativeHome)) throw new Error('Borrowed native home must be an explicit Windows account directory')
    const {desktop} = context
    if (options.previous) {
      const release = await retainDesktop(options.previous, context.directory)
      context.defer('desktop-predecessor-cache', release)
    }
    const manifest = JSON.parse(await readFile(join(context.directory, 'manifest.json'), 'utf8'))
    const directory = hostPath(win32.join(desktop.root, 'trials', manifest.id)), configuration = join(directory, 'private.json')
    await mkdir(directory, {recursive: true})
    await context.evidence.json('desktop/location', {directory, profile: join(directory, 'profile')})
    await writeJson(configuration, {runtime: desktop, dependencies: desktop.dependencies, directory: windowsPath(directory),
      ...(options.assembly ? {assembly: options.assembly} : {}),
      ...(options.account ? {account: options.account} : {}),
      ...(options.previous ? {previous: options.previous} : {}),
      ...(options.nativeHome ? {nativeHome: options.nativeHome} : {}),
      source: windowsPath(process.cwd()), deadline: context.deadline, evidenceBytes: context.evidence.remainingBytes, logLevel: manifest.logLevel ?? 'debug',
      ...(context.executionProfile ? {executionProfile: context.executionProfile} : {}),
      observerEnvironment: Object.fromEntries((options.observerCredentials ?? []).map(key => {
        const value = process.env[key]
        if (!value) throw new Error('Missing desktop observer credential: ' + key)
        return [key, value]
      })),
      environment: Object.fromEntries((options.credentials ?? ['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'SERPER_API_KEY']).flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))})
    context.defer('desktop-credentials', () => rm(configuration, {force: true}))
    if (options.previous) context.defer('desktop-installation', () => rm(join(directory, 'installation'), {recursive: true, force: true, maxRetries: 3, retryDelay: 200}))
    const command = [desktop.node, windowsPath(resolve('evals/windows/bootstrap.mjs')), windowsPath(configuration)].map(windowsArgument).join(' ')
    let child: ProcessDriver | undefined
    // Runs before the process collector closes the Job Object lifetime pipe.
    context.collect('desktop-finalization', async signal => {
      if (!child) return
      await writeJson(join(directory, 'cancel.json'), {reason: 'Evaluation is collecting final evidence'})
      await child.wait(AbortSignal.any([signal, AbortSignal.timeout(25000)]))
    })
    child = await ProcessDriver.start(context, 'windows-job', hostPath(desktop.job),
      [String(Math.max(1, context.deadline - Date.now() + 30000)), windowsPath(directory), command,
        ...(process.env.BERRY_WORKLOAD_ID ? [process.env.BERRY_WORKLOAD_TELEMETRY!, process.env.BERRY_WORKLOAD_SESSION!] : [])], 8388608, true)
    context.collect('desktop', async () => {
      await copyFile(join(directory, 'usage.json'), join(context.directory, 'usage.json')).catch(error => {if (error.code !== 'ENOENT') throw error})
      await collectDesktopEvidence(directory, context.evidence)
      await context.evidence.retireReplica(join(directory, 'evidence'), 'desktop/')
    })
    let closed = false
    void child.done.then(() => {closed = true})
    for (;;) {
      context.signal.throwIfAborted()
      const ready = await readFile(join(directory, 'ready.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
      if (ready) return new DesktopDriver(context, directory, child, ready.origin)
      if (closed) throw new Error('Windows desktop stopped before readiness; inspect windows-job diagnostics')
      await delay(100, undefined, {signal: context.signal})
    }
  }
  async run(module: string, input: unknown = {}, connection?: {url: string; token: string; sameHost?: boolean}) {
    const path = sourcePath(process.cwd(), module)
    const snapshot = JSON.parse(await readFile(join(process.cwd(), 'snapshot.json'), 'utf8'))
    if (!snapshot.files[path]) throw new Error('Desktop journey is absent from the source snapshot')
    await this.#context.evidence.json('desktop/journey', {module: path, input})
    await writeJson(join(this.#directory, 'command.json'), {module: path, input, ...(connection ? {connection} : {})})
    try {
      const exit = await this.#process.wait(this.#context.signal)
      if (exit.code !== 0 || exit.error) throw new Error('Desktop journey failed; inspect retained desktop evidence and windows-job diagnostics')
    } finally {await rm(join(this.#directory, 'command.json'), {force: true})}
  }
}
