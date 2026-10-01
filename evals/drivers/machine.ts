import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {buildAssembly, openAssembly, startAssembly} from '../../composition/assembly.ts'
import {components} from '../../composition/components.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Api, type Execution} from '../../clients/shared/api.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {TrialContext} from '../scenario.ts'
import {sourcePath} from '../snapshot.ts'

// This owner hosts the real composition. Scenario interactions use its ordinary
// client; internal Control objects are not exposed to product scenarios.
export class MachineDriver {
  readonly #context: TrialContext
  readonly #bytes: Uint8Array
  #components: Awaited<ReturnType<typeof components>> | undefined
  #host: Host | undefined
  #api: Api | undefined
  #roots = new Set<string>()
  #sequence = 0
  get api(): Api { if (!this.#api) throw new Error('Test machine is closed'); return this.#api }
  private constructor(context: TrialContext, bytes: Uint8Array) { this.#context = context; this.#bytes = bytes }
  static async open(context: TrialContext, path: string): Promise<MachineDriver> {
    const driver = new MachineDriver(context, buildAssembly(sourcePath(process.cwd(), path)))
    context.defer('machine', () => driver.close())
    context.collect('machine', signal => driver.capture(signal))
    await context.evidence.save('assembly.bundle', driver.#bytes, 'application/json')
    await driver.#open()
    return driver
  }
  async #open() {
    const state = join(this.#context.directory, 'machine.sqlite')
    this.#components = await components({workspace: this.#context.workspace, state, environment: {PATH: process.env.PATH ?? ''},
      ...(process.env.SERPER_API_KEY ? {web: {serperKey: process.env.SERPER_API_KEY}} : {})})
    const keys = {...(process.env.OPENROUTER_API_KEY ? {openrouter: process.env.OPENROUTER_API_KEY} : {}),
      ...(process.env.ANTHROPIC_API_KEY ? {anthropic: process.env.ANTHROPIC_API_KEY} : {})}
    const resource = this.#components
    const {machine, assembly} = await openAssembly(state, this.#bytes, resource.bind, keys, fetch, resource.code, resource.environment, resource.files)
    try {
      const executionId = await startAssembly(machine, assembly, Date.now())
      const token = randomBytes(32).toString('hex')
      this.#host = new Host(machine, {entry: assembly.entry, exports: assembly.exports, limits: assembly.limits, token,
        ...(executionId ? {executionId} : {})}, new SystemClock(), resource.resources)
      this.#api = new Api({url: await this.#host.listen(), token}, fetch, 'poll')
      await this.#context.evidence.json(`machine/open-${++this.#sequence}`, await this.api.info(this.#context.signal))
    } catch (error) { await machine.close(); throw error }
  }
  async close() {
    try { await this.#host?.close() }
    finally { this.#host = undefined; this.#api = undefined; await this.#components?.close(); this.#components = undefined }
  }
  async reopen() { await this.close(); await this.#open() }
  async start(input: Json, requestId: string): Promise<string> {
    return this.#action('start', {input, requestId}, () => this.api.start(requestId, this.#context.signal, input))
  }
  async invoke(root: string, entry: string, input: Json, requestId: string): Promise<string> {
    return this.#action('invoke', {root, entry, input, requestId}, () => this.api.invoke(root, entry, requestId, this.#context.signal, input))
  }
  async #action(name: string, args: Json, action: () => Promise<string>): Promise<string> {
    const id = ++this.#sequence
    await this.#context.evidence.json(`actions/${id}/intent`, {name, args})
    const execution = await action()
    this.#roots.add(execution)
    await this.#context.evidence.json(`actions/${id}/receipt`, {execution})
    return execution
  }
  track(execution: string) { this.#roots.add(execution) }
  async wait(id: string, predicate: (view: Execution) => boolean = view => view.outcome !== null): Promise<Execution> {
    for (;;) {
      this.#context.signal.throwIfAborted()
      const view = await this.api.inspect(id, this.#context.signal)
      if (predicate(view)) return view
      await delay(100, undefined, {signal: this.#context.signal})
    }
  }
  async capture(signal: AbortSignal) {
    await this.#context.evidence.json('machine/final', await this.api.info(signal))
    for (const [index, id] of [...this.#roots].entries()) {
      await this.#context.evidence.json(`executions/${index}/view`, await this.api.inspect(id, signal))
      await this.#context.evidence.json(`executions/${index}/calls`, await this.api.calls(id, signal))
    }
    await this.#context.evidence.save('history.bundle', this.api.export(undefined, signal,
      {bytes: this.#context.evidence.remainingBytes, values: 200_000}), 'application/json')
  }
}
