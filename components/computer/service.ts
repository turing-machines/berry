import type {ComponentContent} from '../contracts.ts'
import {ServiceUncertain, type ServiceDriver, type ServiceHandle} from '../../machine/services.ts'
import type {ServiceConnectionAccess} from '../../machine/service-driver.ts'
import {recipientSchema, type Recipient} from '../../machine/endpoint.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {validateInput, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {isReference, reference} from '../../machine/memory/memory.ts'
import {isObject} from '../../utils/object.ts'
import {Refusal, type Workspace} from '../../adapters/workspace/workspace.ts'
import type {ProcessHandle} from '../../machine/computer.ts'
import type {LocalComputerResource} from './resource.ts'
import {validateEnvironment} from '../../adapters/secrets/environment.ts'
import type {Environment} from '../../machine/secrets.ts'
import {commandProperties} from './tools.ts'
import {readRetainedDirectory} from '../../adapters/workspace/directory.ts'
import {materializeProgram, programEntry} from '../../adapters/workspace/program.ts'
import {Pty} from './pty.ts'
import {terminalView} from './terminal.ts'
import {OwnerUnavailable} from './owner.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'
import {dirname} from 'node:path'
import {readInvocationAuthority, type InvocationAuthority} from '../../machine/invocation-authority.ts'
import type {ToolDelegation} from '../../machine/control/tool.ts'

import {sessionPresentation, retiredInput, type HostedServiceDriver} from '../../machine/service-driver.ts'
export const processIOBytes = 1048576
export const processProtocol = 'stdout sends JSONL with exactly {id,content}; id is a non-empty string of at most 256 characters and content matches the recipient input schema. stdin returns {id,accepted} then {id,executionId,outcome}; rejected requests return {id,error:{code,message}} without starting work. Keep the same string id when correlating replies. Diagnostics belong on stderr.'

export const native: ToolDefinition = immutable({ name: "machine.service.start", description: "Start a long-running native process in the workspace and keep it running until machine.service.stop. It outlives this call. Whenever it exits, even with code 0, and after Berry or the computer restarts, Berry starts it again under the same service ID as a new incarnation, never while the previous process may still run; a surviving process is attached again instead. A process that keeps exiting is restarted after growing delays of up to five minutes, and machine.service.inspect shows its reason. This is trusted host code, not a sandbox. Use computer.exec for a finite command or a temporary check. Preserve the returned service ID and machine.service.inspect observations; do not launch another process to poll status. terminal allocates a shared interactive PTY/ConPTY. A running process is not proof of HTTP readiness, successful rendering or completion of its task.",
  input: {type: 'object', properties: {name: {type: 'string'}, ...commandProperties, url: {type: 'string', description: 'Optional HTTP interface served by this process: http://127.0.0.1:<port>/. The start waits up to 30 seconds for this URL to answer and reports ready: true or false in the receipt and in inspections; a spawned process is not a listening server.'},
    scope: sessionPresentation,
    terminal: {type: 'object', description: "Allocate a shared PTY/ConPTY and one authoritative VT screen. Supply cols (20..240) and rows (5..80), an explicit shell/program and args. The service view and agent use the same terminal. machine.service.inspect exposes the current screen and cursor; machine.service.connect without recipient observes screen revisions, and machine.service.write sends exact UTF-8 keys (for example \\r for Enter). No pipe EOF or separate stderr exists. Cannot combine with url or a JSONL recipient.", properties: {cols: {type: 'integer', minimum: 20, maximum: 240}, rows: {type: 'integer', minimum: 5, maximum: 80}}, required: ['cols', 'rows'], additionalProperties: false},
    program: {type: 'object', description: 'Optional exact retained directory bundle. Materializes private program files for this service; cwd remains the separate mutable workspace. With command, invokes that interpreter with the captured entry as its first argument. Without command, directly executes an executable entry. No dependency download or installation scripts.', properties: {
      root: {type: 'string', description: 'Exact retained directory root, including a content import captured by this composition.'},
      entry: {type: 'string', description: 'Relative slash-separated file path inside that directory, for example server/main.mjs.'},
    }, required: ['root', 'entry'], additionalProperties: false},
    recipient: {...recipientSchema, description: `Optional service-owned JSONL endpoint: {root,entry,limits:{calls,steps,concurrency,timeout}}. Only finite prepared exports. ${processProtocol} Attached again to every incarnation. Each message starts separately bounded work; no owner credentials are exposed. Do not also call machine.service.connect.`}},
    required: ['name'], additionalProperties: false}, output: {type: 'object'} })


export class ProcessServiceDriver implements HostedServiceDriver {
  readonly name = 'process'
  readonly definition: ToolDefinition
  readonly delegation?: ToolDelegation
  readonly version: string
  readonly recover?: NonNullable<ServiceDriver['recover']>
  readonly inspect?: NonNullable<ServiceDriver['inspect']>
  readonly #content: Pick<ComponentContent, 'value'>
  readonly #clock: Clock
  readonly #workspace: Workspace
  readonly #computer: LocalComputerResource
  readonly #grants: readonly string[] | undefined
  readonly #descriptor: Json
  #connections: ServiceConnectionAccess | undefined
  constructor(content: Pick<ComponentContent, 'value'>, clock: Clock, workspace: Workspace, computer: LocalComputerResource, grants?: readonly string[], accepted?: Json) {
    this.#content = content; this.#clock = clock; this.#workspace = workspace; this.#computer = computer
    this.#grants = grants && immutable(grants)
    if (grants !== undefined) this.delegation = immutable({permissions: grants, defaults: []})
    this.definition = {...native, description: native.description.replace('This is trusted host code, not a sandbox.', computer.description)}
    // The identity names what governs execution, not the Tool's text, so a
    // reworded Tool never strands the services it started.
    this.#descriptor = immutable(accepted ?? {implementation: 'process-service-v3', workspace: workspace.version, computer: computer.version, durable: computer.durable,
      grants: grants ?? null, authority: 'admitted-recipient', bytes: processIOBytes, inputBytes: processIOBytes, diagnostics: 1024, io: true})
    this.version = address(this.#descriptor)
    if (computer.durable) {
      this.recover = async (id, configuration, signal, desired, serviceId) => {
        const stopped = await computer.termination(id)
        signal.throwIfAborted()
        if (stopped) return {stopped}
        const process = await computer.attach(id), observation = await process.read()
        // A journal-only unknown observation is not an acquired live owner.
        // It must not publish endpoint/IO access or prevent operator resolution.
        if (observation.state === 'unknown') throw new ServiceUncertain(observation.reason ?? 'Original process ownership is unconfirmed')
        return this.#handle(serviceId, configuration, signal, process, undefined, desired === 'running')
      }
      this.inspect = this.#inspect.bind(this)
    }
  }
  connect(connections: ServiceConnectionAccess): void {
    if (this.#connections) throw new Error('Process service driver is already attached')
    this.#connections = connections
  }
  delegated(grants: readonly string[]) {
    const driver = address(grants) === address(this.#grants ?? null) ? this
      : new ProcessServiceDriver(this.#content, this.#clock, this.#workspace, this.#computer, grants)
    return {driver, configuration: driver.#descriptor}
  }
  // The exact identity a retained service or Tool Target was accepted under,
  // reproduced from its retained constructor input within the current ceiling.
  // Earlier identities of the same execution are reproduced only when every
  // other execution field is unchanged, so this implementation runs it: the
  // v2 identity also hashed that day's Tool text, and one accepted before the
  // Computer stopped naming its launch environment holds its predecessor.
  retained(captured: Json | undefined, ceiling: readonly string[] | undefined): ProcessServiceDriver | undefined {
    if (!isObject(captured)) return
    const {grants} = captured
    if (grants === null ? this.#grants !== undefined : !Array.isArray(grants) || !ceiling || new Set(grants).size !== grants.length
      || !grants.every(id => typeof id === 'string' && ceiling.includes(id))) return
    const variant = grants === null ? this : this.delegated(grants as string[]).driver
    if (address(variant.#descriptor) === address(captured)) return variant
    const {definition: _, implementation, ...execution} = captured
    const computer = execution.computer === this.#computer.predecessor ? {computer: this.#computer.version} : {}
    if (implementation !== 'process-service-v2' && implementation !== 'process-service-v3'
      || address({...execution, ...computer, implementation: 'process-service-v3'}) !== variant.version) return
    return new ProcessServiceDriver(this.#content, this.#clock, this.#workspace, this.#computer, variant.#grants, captured)
  }
  #connection(): ServiceConnectionAccess {
    if (!this.#connections) throw new Error('Process service driver is not attached')
    return this.#connections
  }
  #configuration(configuration: Json) {
    if (!isObject(configuration)) throw new Error('Invalid process configuration')
    const {authority, ...input} = retiredInput(configuration)
    const recipient = input.recipient
    const program = configuration.program
    const decoded = {...input, ...(isObject(recipient) && isReference(recipient.root!) ? {recipient: {...recipient, root: recipient.root.$ref}} : {}),
      ...(isObject(program) && isReference(program.root!) ? {program: {...program, root: program.root.$ref}} : {})}
    validateInput(native, decoded)
    if (recipient === undefined && authority !== undefined) throw new Error('Process authority requires a recipient')
    return {...decoded, ...(recipient === undefined ? {} : {authority: readInvocationAuthority(authority)})} as {
      command?: string; args?: string[]; cwd?: string; environment?: Environment; url?: string; recipient?: Recipient;
      authority?: InvocationAuthority; program?: {root: string; entry: string}; terminal?: {cols: number; rows: number}}
  }
  async #handle(id: string, configuration: Json, signal: AbortSignal, process: ProcessHandle, cleanup?: () => Promise<void>, accepting = true): Promise<ServiceHandle> {
    const args = this.#configuration(configuration)
    let terminal: Awaited<ReturnType<typeof terminalView>> | undefined
    try {
      await process.ready
      terminal = accepting && args.terminal ? await terminalView(process, this.#clock) : undefined
      const probe = async (ms: number) => {
        try {await fetch(args.url!, {signal: AbortSignal.any([signal, AbortSignal.timeout(ms)])}); return true} catch {return false}
      }
      let ready = false
      if (args.url && accepting) {
        const deadline = this.#clock.now() + 30000
        while (!process.finished && !ready && this.#clock.now() < deadline) {
          ready = await probe(2000)
          if (!ready) await this.#clock.wait(250, signal)
        }
      }
      const project = (screen: NonNullable<Awaited<ReturnType<ProcessHandle['read']>>['screen']>) =>
        ({cols: screen.cols, rows: screen.rows, x: screen.x, y: screen.y, lines: screen.lines})
      const handle: ServiceHandle = {...(args.url ? {endpoint: {protocol: 'http' as const, url: args.url}} : {}), read: async () => {
        const {stdout, stderr, diagnostics, cursor, more, screen, ...observation} = await process.read()
        return {...observation, cursor, more, stdout: stdout.slice(0, 1024), stderr: diagnostics ?? stderr.slice(-1024),
          ...(screen ? {screen: project(screen)} : {}), ...(terminal ? {url: terminal.url, presentation: 'terminal/1'} : {}),
          ...(args.url ? {url: args.url, presentation: 'web/1', ready: process.finished ? false : await probe(1000)} : {})}
      }, io: {bytes: processIOBytes,
        read: async (signal, cursor = process.cursor) => {
          for (;;) {
            const page = await process.observe(cursor, 30000, signal)
            if (page.state === 'unknown') throw new ServiceUncertain(page.reason ?? 'Original process owner is unavailable')
            if (page.cursor !== cursor || page.state === 'exited') {
              const {screen, ...observation} = page
              return {cursor: page.cursor, content: {...observation, ...(screen ? {screen: project(screen)} : {})}, closed: page.state === 'exited' && !page.more}
            }
          }
        }, acknowledge: cursor => process.discard(cursor), write: (chars, end, signal) => process.write(chars, end, signal),
      }, done: process.done.then(async () => {
        const result = await process.read()
        if (result.reason || result.exitCode !== 0 || result.truncated) throw new Error(result.reason ?? (result.truncated ? 'Service output limit reached' : `Service exited with ${result.signal ?? result.exitCode}`))
      }).catch(error => {if (error instanceof OwnerUnavailable || error instanceof SandboxUncertain) throw new ServiceUncertain(error.message); throw error}).finally(cleanup),
        close: async () => {try {await terminal?.close(); await process.stop(); await process.done} finally {await cleanup?.()}}}
      if (accepting && args.recipient && !process.finished) {
        await this.#connection().attach(id, handle.io!, signal, args.recipient, args.authority!)
        // The configured endpoint consumes this stream. Publish observations
        // and lifecycle, not a second raw-IO capability over the same bytes.
        const {io: _io, ...connected} = handle
        return connected
      }
      return handle
    } catch (error) {await terminal?.close(); await process.stop(); await process.done.catch(() => {}); await cleanup?.(); throw error}
  }
  observe(record: Json | undefined): Json | undefined {
    return isObject(record) && typeof record.id === 'string' ? {...record, io: this.#connection().observe(record.id)} : record
  }
  async prepare(input: Json, call: {id: string; signal: AbortSignal}): Promise<Json> {
    input = immutable(input)
    validateInput(native, isObject(input) ? retiredInput(input) : input)
    let retained = input
    if (isObject(input) && input.recipient !== undefined) {
      const recipient = input.recipient as Recipient
      if ('execution' in recipient) throw new Error('A service-owned recipient must be a finite installed export')
      const authority = await this.#connection().authorize(recipient, {kind: this.delegation ? 'delegation' : 'call', call: call.id})
      this.#requireGrant(authority)
      retained = {...input, recipient: {...recipient, root: reference(recipient.root)}, authority: authority!} as Json
    }
    if (isObject(input) && isObject(input.program)) retained = {...retained as Record<string, Json>, program: {...input.program, root: reference(input.program.root as string)}}
    call.signal.throwIfAborted()
    return retained
  }
  #requireGrant(authority: InvocationAuthority | undefined): void {
    if (!authority) throw new Error('Process recipient requires captured invocation authority')
    if (this.#grants && authority.permissions.some(id => !this.#grants!.includes(id))) throw new Error('Recipient exceeds this process driver delegation grant')
  }
  async #inspect(id: string): Promise<Json | undefined> {
    try {
      const journal = await this.#computer.inspect(id)
      if (!journal) return undefined
      const {screen, stdout, stderr, ...value} = journal.observation
      return {...value, stdout: stdout.slice(0, 1024), stderr: stderr.slice(-1024), journal: true,
        ...(journal.failure ? {reason: journal.failure} : {}),
        ...(screen ? {screen: {cols: screen.cols, rows: screen.rows, x: screen.x, y: screen.y, lines: screen.lines}} : {}),
        ...(!journal.finished || journal.cleanupFailure ? {state: 'unknown', reason: journal.cleanupFailure ?? 'Retained observation only; no live owner was authenticated'} : {})}
    } catch {return {state: 'unknown', reason: 'Retained process journal is unavailable'}}
  }
  async validate(configuration: Json): Promise<void> {
    const args = this.#configuration(configuration)
    validateEnvironment(args.environment ?? [])
    if (args.terminal) {
      Pty.dimensions(args.terminal.cols, args.terminal.rows)
      if (args.url || args.recipient) throw new Refusal('A terminal provides a shared screen, not an HTTP application URL or a JSONL recipient')
    }
    if (args.url && this.#computer.sandboxed) throw new Refusal('This sandbox publishes no HTTP ports. Use a stdio service or the retained-content serve Tool; no process was started.')
    if (args.recipient) {
      this.#requireGrant(args.authority)
      await this.#connection().verify(args.recipient, args.authority)
    }
    if ((!args.command && !args.program) || args.command !== undefined && (!args.command || args.command.includes('\0')) || args.args?.some(arg => arg.includes('\0'))) throw new Error('Supply a command or a captured program; process arguments must not contain NUL bytes')
    if (args.program) {
      // A root that is not a retained directory snapshot names nothing to materialize.
      const snapshot = await readRetainedDirectory(ref => this.#content.value(ref), args.program.root).catch(error => {
        if (error instanceof Error && error.message.startsWith('Unknown value')) throw new Error(`No retained directory at ${args.program!.root}. program.root is the retained directory root for the program's files; a composition root, a prepared root or a workspace path does not identify one. Nothing was started.`)
        throw error
      })
      programEntry(snapshot.directory, args.program.entry, args.command === undefined)
    }
    if (args.url) {
      const url = new URL(args.url)
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) throw new Error('Service UI must use a loopback HTTP URL')
    }
    await this.#workspace.directory(args.cwd ?? '.')
  }
  async start(id: string, configuration: Json, signal: AbortSignal, serviceId = id): Promise<ServiceHandle> {
    const args = this.#configuration(configuration)
    if (args.recipient) {this.#requireGrant(args.authority); await this.#connection().verify(args.recipient, args.authority)}
    const cwd = await this.#workspace.directory(args.cwd ?? '.')
    const program = args.program ? await materializeProgram(ref => this.#content.value(ref), args.program.root, args.program.entry, args.command === undefined, signal) : undefined
    let process: ProcessHandle
    try { process = await this.#computer.own(id, {command: args.command ?? program!.entry,
      args: [...(program && args.command ? [program.entry] : []), ...(args.args ?? [])], cwd, timeout: null, bytes: processIOBytes, inputBytes: processIOBytes,
      ...(program ? {program: program.directory} : {}), ...(args.terminal ? {terminal: args.terminal} : {})}, args.environment,
      signal, program ? dirname(program.directory) : undefined)
    } catch (error) {
      if (error instanceof OwnerUnavailable || error instanceof SandboxUncertain) throw new ServiceUncertain(error.message)
      await program?.close(); throw error
    }
    return this.#handle(serviceId, configuration, signal, process, this.#computer.durable ? undefined : program?.close)
  }
}
