import type { Machine } from '../machine/machine.ts'
import { Services, ServiceRefusal, ServiceUncertain, type ServiceDriver, type ServiceHandle } from '../machine/services.ts'
import { ServiceConnections } from './service-connections.ts'
import { recipientSchema, type Recipient } from '../machine/endpoint.ts'
import { Schedules, scheduleDefinition, type ScheduleConfiguration } from '../machine/schedules.ts'
import type { Binding } from '../machine/control/step.ts'
import type { Clock } from '../machine/control/clock.ts'
import { validateInput, type ToolDefinition, type Schema } from '../machine/control/tool-definition.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { isReference, reference } from '../machine/memory/memory.ts'
import { isObject } from '../utils/object.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { Site } from '../server/site.ts'
import type { Resource } from '../server/resource.ts'
import {readResources} from '../machine/resources.ts'
import {htmlFiles} from '../server/files.ts'
import { Refusal, type Workspace } from '../adapters/workspace/workspace.ts'
import type { ProcessHandle } from '../adapters/computer/process.ts'
import {Computer} from '../adapters/computer/computer.ts'
import {validateEnvironment, type Environment} from '../adapters/secrets/vault.ts'
import { commandProperties } from '../adapters/computer/tools.ts'
import {directoryBundleLimits} from '../adapters/workspace/directory.ts'
import {materializeProgram, programEntry} from '../adapters/workspace/program.ts'
import {resolveInstance, type InstanceScope} from './instance.ts'
import {Pty} from '../adapters/computer/pty.ts'
import {terminalView} from './terminal.ts'
import {OwnerUnavailable} from '../adapters/computer/owner.ts'
import {dirname} from 'node:path'

const processIOBytes = 1048576
const instancePresentation: Schema = {type: 'string', enum: ['instance'], description: 'Explicitly attach this service view to the calling instance. The machine resolves its identity from the admitted call; no instance ID is accepted from input. Omit for an independent service. Attachment grants no additional authority and does not couple closing a view to stopping the service.'}
const processProtocol = 'stdout sends JSONL with exactly {id,content}; id is a non-empty string of at most 256 characters and content matches the recipient input schema. stdin returns {id,accepted} then {id,executionId,outcome}; rejected requests return {id,error:{code,message}} without starting work. Keep the same string id when correlating replies. Diagnostics belong on stderr.'

const web: ToolDefinition = { name: 'serve', description: 'Serve packaged HTML, CSS, JavaScript and media from an installed composition as an ordinary local website. Optional public native exports are callable over its scoped HTTP API. Returns a durable service identity. No model or conversation is required. Closing its view does not stop serving. Inspect the returned service and open its actual URL to verify readiness and behavior. A listening HTTP service alone does not prove that the interface renders or that its application actions work.',
  input: {type: 'object', properties: {name: {type: 'string'}, root: {type: 'string', description: 'Accepted sha256: installation root containing the site resources, not a workspace path. Use start_service for a workspace server.'},
    index: {type: 'string', description: 'Exact packaged HTML URI, e.g. file:///index.html.'}, scope: instancePresentation, restore: {type: 'boolean', description: 'Restore serving after host restart; defaults to true.'}}, required: ['name', 'root', 'index'], additionalProperties: false}, output: {type: 'object'} }
const native: ToolDefinition = { name: 'start_service', description: 'Start an independently owned native process in the workspace. It outlives this call and ends on stop, output limit or orderly host shutdown. Configured persistent hosts keep a separate authenticated owner and bounded journal across backend crashes; recovery attaches to that original process without relaunch or replay. An unavailable owner leaves explicit uncertainty. This is trusted host code, not a sandbox. Failed or uncertain launches are not retried. restore permits a fresh start after confirmed orderly shutdown, never after an uncertain crash. Preserve the returned service ID and inspect_services observations; do not launch another process to poll status. terminal allocates a shared interactive PTY/ConPTY. A running process is not proof of HTTP readiness, successful rendering or completion of its task.',
  input: {type: 'object', properties: {name: {type: 'string'}, ...commandProperties, restore: {type: 'boolean'}, url: {type: 'string', description: 'Optional HTTP interface served by this process: http://127.0.0.1:<port>/. The start waits up to 30 seconds for this URL to answer and reports ready: true or false in the receipt and in inspections; a spawned process is not a listening server.'},
    scope: instancePresentation,
    terminal: {type: 'object', description: 'Allocate a shared PTY/ConPTY and one authoritative VT screen. Supply cols (20..240) and rows (5..80), an explicit shell/program and args. The service view and agent use the same terminal. inspect_services exposes the current screen and cursor; connect_service without recipient observes screen revisions, and write_service sends exact UTF-8 keys (for example \\r for Enter). No pipe EOF or separate stderr exists. Cannot combine with url or a JSONL recipient.', properties: {cols: {type: 'integer', minimum: 20, maximum: 240}, rows: {type: 'integer', minimum: 5, maximum: 80}}, required: ['cols', 'rows'], additionalProperties: false},
    program: {type: 'object', description: 'Optional exact retained directory bundle. Materializes private program files for this service; cwd remains the separate mutable workspace. With command, invokes that interpreter with the captured entry as its first argument. Without command, directly executes an executable entry. No dependency download or installation scripts.', properties: {
      root: {type: 'string', description: 'Exact retained directory root, including a content import captured by this composition.'},
      entry: {type: 'string', description: 'Relative slash-separated file path inside that directory, for example server/main.mjs.'},
    }, required: ['root', 'entry'], additionalProperties: false},
    recipient: {...recipientSchema, description: `Optional service-owned JSONL endpoint: {root,entry,limits:{calls,steps,concurrency,timeout}}. Only finite prepared exports. ${processProtocol} Reattached to a fresh process on confirmed orderly restoration. Each message starts separately bounded work; no owner credentials are exposed. Do not also call connect_service.`}},
    required: ['name'], additionalProperties: false}, output: {type: 'object'} }

// Assembly connects retained service intent to the two concrete host facilities.
// The web API invokes Machine admission, never a Tool implementation directly.
export class Hosting {
  readonly services: Services
  readonly schedules: Schedules
  readonly connections: ServiceConnections
  readonly bindings: readonly Binding[]
  readonly resource: Resource
  readonly scheduleResource: Resource

  constructor(machine: Machine, clock: Clock, workspace?: Workspace, environment: Readonly<Record<string, string>> = {}, grants?: readonly string[], instanceScope?: InstanceScope, computer = new Computer(environment, clock)) {
    if (!machine.state) throw new Error('Hosting requires persistent state')
    const processDefinition = {...native, description: native.description.replace('This is trusted host code, not a sandbox.', computer.description)}
    const installed = (root: string) => {
      const found = machine.installations.find(item => item.root === root)
      if (!found?.available) throw new Error(found?.reason ?? 'Unknown site installation')
      return found.installation
    }
    const siteConfiguration = (configuration: Json) => {
      if (!isObject(configuration) || !isReference(configuration.root!)) throw new Error('Site requires an installation reference')
      const decoded = {...configuration, root: configuration.root.$ref}
      validateInput(web, decoded)
      return decoded as {root: string; index: string}
    }
    const content = async (configuration: Json) => {
      const {root, index} = siteConfiguration(configuration)
      const source = installed(root), graph = importBundle(await machine.export(source.composition.$ref))
      const resources = machine.installations.find(item => item.root === root)!.description.resources ?? []
      return htmlFiles(readResources(ref => graph.memory.get(ref), resources), index)
    }
    const drivers: ServiceDriver[] = [{ name: 'http', version: address({implementation: 'http-service-v1', definition: web}), recoverable: true,
      validate: async configuration => { await content(configuration) },
      start: async (id, configuration) => {
        const {root} = siteConfiguration(configuration)
        const files = await content(configuration)
        const prefix = `site:${address(id).slice(7, 39)}:`
        let admitting = 0
        const site = new Site({...files,
          call: async (name, input, requestId) => {
            if (!installed(root).exports.some(entry => entry.name === name)) throw new Error('Site export is not granted')
            let active = 0, after = 0
            for (;;) {
              const page = machine.queries.list({active: true, roots: true, after, limit: 128})
              active += page.items.filter(item => item.requestId?.startsWith(prefix)).length
              if (!page.more) break
              after = page.cursor
            }
            const receipt = prefix + address(requestId).slice(7)
            if (active + admitting >= 8 && !machine.queries.request(receipt)) throw new Error('Site execution capacity reached')
            admitting++
            try {
              const executionId = await machine.invoke(root, name, input,
                {calls: 64, steps: 192, concurrency: 2, deadline: clock.now() + 300000}, receipt)
              return {executionId}
            } finally { admitting-- }
          },
          inspect: id => {
            const execution = machine.inspect(id)
            if (!execution.requestId?.startsWith(prefix)) throw new Error('Execution is outside this site')
            return {executionId: id, outcome: execution.outcome}
          },
        })
        try { const url = await site.listen(); return {read: () => ({url, status: 'listening'}), close: () => site.close()} }
        catch (error) { await site.close(); throw error }
      },
    }]
    const processConfiguration = (configuration: Json) => {
      if (!isObject(configuration)) throw new Error('Invalid process configuration')
      const recipient = configuration.recipient
      const program = configuration.program
      const decoded = {...configuration, ...(isObject(recipient) && isReference(recipient.root!) ? {recipient: {...recipient, root: recipient.root.$ref}} : {}),
        ...(isObject(program) && isReference(program.root!) ? {program: {...program, root: program.root.$ref}} : {})}
      validateInput(native, decoded)
      return decoded as {command?: string; args?: string[]; cwd?: string; environment?: Environment; url?: string; recipient?: Recipient; program?: {root: string; entry: string}; terminal?: {cols: number; rows: number}}
    }
    const processHandle = async (id: string, configuration: Json, signal: AbortSignal, process: ProcessHandle, cleanup?: () => Promise<void>, accepting = true): Promise<ServiceHandle> => {
      const args = processConfiguration(configuration)
      let terminal: Awaited<ReturnType<typeof terminalView>> | undefined
      try {
        await process.ready
        terminal = accepting && args.terminal ? await terminalView(process) : undefined
        const probe = async (ms: number) => {
          try {await fetch(args.url!, {signal: AbortSignal.any([signal, AbortSignal.timeout(ms)])}); return true} catch {return false}
        }
        let ready = false
        if (args.url && accepting) {
          const deadline = clock.now() + 30000
          while (!process.finished && !ready && clock.now() < deadline) {
            ready = await probe(2000)
            if (!ready) await clock.wait(250, signal)
          }
        }
        const project = (screen: NonNullable<Awaited<ReturnType<ProcessHandle['read']>>['screen']>) =>
          ({cols: screen.cols, rows: screen.rows, x: screen.x, y: screen.y, lines: screen.lines})
        const handle: ServiceHandle = {read: async () => {
          const {stdout, stderr, diagnostics, cursor, more, screen, ...observation} = await process.read()
          return {...observation, cursor, more, stdout: stdout.slice(0, 1024), stderr: diagnostics ?? stderr.slice(-1024),
            ...(screen ? {screen: project(screen)} : {}), ...(terminal ? {url: terminal.url} : {}),
            ...(args.url ? {url: args.url, ready: process.finished ? false : (ready ||= await probe(1000))} : {})}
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
        }).catch(error => {if (error instanceof OwnerUnavailable) throw new ServiceUncertain(error.message); throw error}).finally(cleanup),
          close: async () => {try {await terminal?.close(); await process.stop(); await process.done} finally {await cleanup?.()}}}
        if (accepting && args.recipient && !process.finished) this.connections.attach(id, handle.io!, signal, args.recipient)
        return handle
      } catch (error) {await terminal?.close(); await process.stop(); await process.done.catch(() => {}); await cleanup?.(); throw error}
    }
    if (workspace) drivers.push({ name: 'process', version: address({implementation: 'process-service-v2', workspace: workspace.version, computer: computer.version, durable: computer.durable, grants: grants ?? null, bytes: processIOBytes, inputBytes: processIOBytes, diagnostics: 1024, io: true, definition: native}), recoverable: false,
      ...(computer.durable ? {recover: async (id: string, configuration: Json, signal: AbortSignal, desired: 'running' | 'stopped') => processHandle(id, configuration, signal, await computer.attach(id), undefined, desired === 'running')} : {}),
      ...(computer.durable ? {inspect: async (id: string) => {
        try {
          const journal = await computer.inspect(id)
          if (!journal) return undefined
          const {screen, stdout, stderr, ...value} = journal.observation
          return {...value, stdout: stdout.slice(0, 1024), stderr: stderr.slice(-1024), journal: true,
            ...(journal.failure ? {reason: journal.failure} : {}),
            ...(screen ? {screen: {cols: screen.cols, rows: screen.rows, x: screen.x, y: screen.y, lines: screen.lines}} : {}),
            ...(!journal.finished || journal.cleanupFailure ? {state: 'unknown', reason: journal.cleanupFailure ?? 'Retained observation only; no live owner was authenticated'} : {})}
        } catch {return {state: 'unknown', reason: 'Retained process journal is unavailable'}}
      }} : {}),
      validate: async configuration => {
        const args = processConfiguration(configuration)
        validateEnvironment(args.environment ?? [])
        if (args.terminal) {
          Pty.dimensions(args.terminal.cols, args.terminal.rows)
          if (args.url || args.recipient) throw new Refusal('A terminal provides a shared screen, not an HTTP application URL or a JSONL recipient')
        }
        if (args.url && computer.sandboxed) throw new Refusal('This sandbox publishes no HTTP ports. Use a stdio service or the retained-content serve Tool; no process was started.')
        if (args.recipient) {
          this.connections.validate(args.recipient)
        }
        if ((!args.command && !args.program) || args.command !== undefined && (!args.command || args.command.includes('\0')) || args.args?.some(arg => arg.includes('\0'))) throw new Error('Supply a command or a captured program; process arguments must not contain NUL bytes')
        if (args.program) {
          // A root that is not a retained directory snapshot names nothing to materialize.
          const bytes = await machine.export(args.program.root, directoryBundleLimits).catch(error => {
            if (error instanceof Error && error.message.startsWith('Unknown value')) throw new Error(`No retained directory at ${args.program!.root}. program.root is the root returned by import_directory for the program's files; a composition root, a prepared root or a workspace path does not identify one. Nothing was started.`)
            throw error
          })
          programEntry(bytes, args.program.entry, args.command === undefined)
        }
        if (args.url) {
          const url = new URL(args.url)
          if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) throw new Error('Service UI must use a loopback HTTP URL')
        }
        await workspace.directory(args.cwd ?? '.')
      },
      start: async (id, configuration, signal) => {
        const args = processConfiguration(configuration)
        const cwd = await workspace.directory(args.cwd ?? '.')
        const program = args.program ? await materializeProgram(await machine.export(args.program.root, directoryBundleLimits), args.program.entry, args.command === undefined, signal) : undefined
        let process: ProcessHandle
        try { process = await computer.own(id, {command: args.command ?? program!.entry,
          args: [...(program && args.command ? [program.entry] : []), ...(args.args ?? [])], cwd, timeout: null, bytes: processIOBytes, inputBytes: processIOBytes,
          ...(program ? {program: program.directory} : {}), ...(args.terminal ? {terminal: args.terminal} : {})}, args.environment,
          signal, program ? dirname(program.directory) : undefined)
        } catch (error) {
          if (error instanceof OwnerUnavailable) throw new ServiceUncertain(error.message)
          await program?.close(); throw error
        }
        return processHandle(id, configuration, signal, process, computer.durable ? undefined : program?.close)
      },
    })
    this.services = new Services(machine.state, drivers)
    const connectName = 'connect_service'
    this.connections = new ServiceConnections(machine, this.services, connectName, clock, grants)
    this.schedules = new Schedules(machine, clock)
    const start = (definition: ToolDefinition, driver: string): Binding => ({id: definition.name,
      version: address({implementation: 'hosting-v1', definition, driver: drivers.find(item => item.name === driver)!.version, ...(instanceScope ? {instanceScope: instanceScope.version} : {})}),
      tool: {definition, observe: callId => {
        const service = this.services.observe(callId)
        return driver === 'process' && isObject(service) && typeof service.id === 'string'
          ? {...service, io: this.connections.observe(service.id)} : service
      }, execute: async (input, call) => {
        validateInput(definition, input)
        call.signal.throwIfAborted()
        const configuration = input as {name: string; restore?: boolean; scope?: 'instance'}
        let instanceId: string | undefined
        let retained: Json
        // Reuse driver validation before admission. This phase has no launch or
        // journal effect; failures during service admission still propagate.
        try {
          if (configuration.scope === 'instance') {
            const context = await resolveInstance(machine, call.id, definition.name, 'context', instanceScope)
            if ('error' in context) throw new Error(context.error)
            instanceId = context.instanceId
          }
          retained = driver === 'http' ? {...input as Record<string, Json>, root: reference((input as {root: string}).root)} : input as Json
          if (driver === 'process' && isObject(input) && input.recipient !== undefined) {
            const recipient = input.recipient as Recipient
            await this.connections.authorize(recipient, call.id)
            if ('execution' in recipient) throw new Error('A service-owned recipient must be a finite installed export')
            retained = {...input, recipient: {...recipient, root: reference(recipient.root)}} as Json
          }
          if (driver === 'process' && isObject(input) && isObject(input.program)) {
            retained = {...retained as Record<string, Json>, program: {...input.program, root: reference(input.program.root as string)}}
          }
          await drivers.find(item => item.name === driver)!.validate(retained)
        } catch (error) {
          call.signal.throwIfAborted()
          return {isError: true, content: {error: error instanceof Error ? error.message : 'Invalid service configuration'}}
        }
        const record = await this.services.start(configuration.name, driver, retained, configuration.restore ?? driver === 'http', call.id, call.signal, instanceId)
        // The readiness of a declared HTTP interface is part of the receipt.
        const live = record.status === 'running' ? await this.services.read(record.id).catch(() => undefined) : undefined
        const ready = isObject(live) && typeof live.ready === 'boolean' ? {ready: live.ready} : {}
        return {isError: record.status !== 'running', content: {...record, ...ready}}
      }},
    })
    const control = (name: string, description: string, properties: Record<string, Schema>, required: string[], operation: (input: Record<string, Json>, call: {id: string; signal: AbortSignal}) => Promise<Json>) => {
      const definition: ToolDefinition = {name, description, input: {type: 'object', properties, required, additionalProperties: false}, output: {type: 'object'}}
      return {id: name, version: address({implementation: 'hosting-v1', definition, ...(name === connectName ? {grants: grants ?? null} : {})}), tool: {definition, execute: async (input: Json | undefined, call: {id: string; signal: AbortSignal}) => {
        validateInput(definition, input); call.signal.throwIfAborted()
        try { return {isError: false, content: await operation(input as Record<string, Json>, call)} }
        catch (error) {
          if (!(error instanceof ServiceRefusal || error instanceof Refusal)) throw error
          return {isError: true, content: {error: error.message}}
        }
      }}}
    }
    const stop = control('stop_service', 'Revoke a service and stop its locally owned resource. Data and history are retained. An unknown resource remains explicitly unconfirmed.', {id: {type: 'string'}}, ['id'], async input => this.services.stop(input.id as string))
    const pause = control('pause_schedule', 'Pause future schedule occurrences. Accepted executions continue under their original limits.', {id: {type: 'string'}}, ['id'], async input => this.schedules.pause(input.id as string))
    this.bindings = [start(web, 'http'), ...(workspace ? [start(processDefinition, 'process')] : []),
      control(connectName, `Connect a live service to machine IO. One consumer per service. With recipient, ${processProtocol} A resident execution retains its own state, while a prepared export starts fresh bounded work per message. This channel outlives the creating call/execution but ends at its original deadline, service stop or host shutdown; its request count is capped by the creating execution call allowance. Without recipient, deliver {service,connection,output} pages and {service,connection,closed:true,error?} to the caller input port for an authored protocol, ending with that execution. Returns a connection for explicitly recorded write_service calls. Listening holds no Tool slot and performs no inference. Frames and writes are limited to ${processIOBytes} UTF-8 bytes including the newline. Read pages are independent of message size. Connections are never silently restored.`,
        {id: {type: 'string'}, recipient: recipientSchema}, ['id'],
        (input, call) => this.connections.connect(input.id as string, call.id, call.signal, input.recipient as Recipient | undefined)),
      control('write_service', 'Write exact UTF-8 text to the live connection returned by connect_service in this same execution. No newline is added. end closes stdin. A failed or interrupted write may be partial; never automatically repeat an uncertain write. Old connections cannot address replacement processes.',
        {connection: {type: 'string'}, chars: {type: 'string'}, end: {type: 'boolean'}}, ['connection'], async (input, call) => {
          await this.connections.write(input.connection as string, call.id, (input.chars as string | undefined) ?? '', input.end === true, call.signal)
          return {written: true}
        }),
      control('inspect_services', 'Inspect retained service intent, current HTTP/process observations and IO connections. Compare desired state, observed status, configuration, process result and IO errors for the exact service ID. Output excerpts are bounded diagnostics, not complete logs or proof of application readiness. Unknown process outcomes do not establish termination or success; inspect the application independently before reporting its behavior.', {}, [], async () => ({items: await this.services.list(), io: this.connections.observations()})),
      stop, pause,
      control('inspect_schedules', 'Inspect schedules, their finite admission windows, counts, status and the execution IDs of their most recent occurrences. An active schedule has not necessarily run, and a completed schedule means no more occurrences will be admitted, not that every invocation succeeded. Inspect the referenced execution outcomes to establish work results.', {}, [], () => this.schedules.read()),
      {id: scheduleDefinition.name, version: address({implementation: 'schedules-v1', definition: scheduleDefinition}), tool: {definition: scheduleDefinition,
        execute: async (input, call) => {
          validateInput(scheduleDefinition, input); call.signal.throwIfAborted()
          return {isError: false, content: await this.schedules.create(input as ScheduleConfiguration, call.id)}
        }}},
    ]
    this.resource = {name: 'services', open: async () => { await this.services.open(); await this.connections.open() }, close: async () => { try { await this.connections.close() } finally { await this.services.close() } },
      read: async () => ({items: await this.services.list(), io: this.connections.observations(), ...(this.services.error ? {error: this.services.error} : {})}),
      send: async (value, signal) => {
        signal.throwIfAborted()
        validateInput(stop.tool!.definition, value)
        return this.services.stop((value as {id: string}).id)
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
    this.scheduleResource = {name: 'schedules', open: () => this.schedules.run(), close: () => this.schedules.close(), read: () => this.schedules.read(),
      send: async (value, signal) => {
        signal.throwIfAborted(); validateInput(pause.tool!.definition, value)
        return this.schedules.pause((value as {id: string}).id)
      },
      subscribe: async function* (signal) { while (!signal.aborted) { yield await this.read(signal); await clock.wait(1000, signal) } },
    }
  }
}
