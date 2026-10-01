import type { Machine } from '../machine/machine.ts'
import { Services, ServiceRefusal, type ServiceDriver, type ServiceHandle } from '../machine/services.ts'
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
import {readComposition} from '../native/build.ts'
import {readResources} from '../machine/resources.ts'
import {htmlFiles} from '../server/files.ts'
import { Refusal, type Workspace } from '../adapters/workspace/workspace.ts'
import { Process } from '../adapters/computer/process.ts'
import { commandProperties } from '../adapters/computer/tools.ts'

const processIOBytes = 1048576
const processProtocol = 'stdout sends JSONL with exactly {id,content}; id is a non-empty string of at most 256 characters and content matches the recipient input schema. stdin returns {id,accepted} then {id,executionId,outcome}; rejected requests return {id,error:{code,message}} without starting work. Keep the same string id when correlating replies. Diagnostics belong on stderr.'

const web: ToolDefinition = { name: 'serve', description: 'Serve packaged HTML, CSS, JavaScript and media from an installed composition as an ordinary local website. Optional public native exports are callable over its scoped HTTP API. Returns a durable service identity. No model or conversation is required. Closing its view does not stop serving. Inspect the returned service and open its actual URL to verify readiness and behavior. A listening HTTP service alone does not prove that the interface renders or that its application actions work.',
  input: {type: 'object', properties: {name: {type: 'string'}, root: {type: 'string', description: 'Accepted sha256: installation root containing the site resources, not a workspace path. Use start_service for a workspace server.'},
    index: {type: 'string', description: 'Exact packaged HTML URI, e.g. file:///index.html.'}, restore: {type: 'boolean', description: 'Restore serving after host restart; defaults to true.'}}, required: ['name', 'root', 'index'], additionalProperties: false}, output: {type: 'object'} }
const native: ToolDefinition = { name: 'start_service', description: 'Start an independently owned native process in the workspace. It outlives this call and ends on stop, output limit or host shutdown. This is trusted host code, not a sandbox. Failed or uncertain launches are not retried. restore permits a fresh start after confirmed orderly shutdown, never after an uncertain crash. Preserve the returned service ID and inspect_services observations; do not launch another process to poll status. A running process is not proof of HTTP readiness, successful rendering or completion of its task.',
  input: {type: 'object', properties: {name: {type: 'string'}, ...commandProperties, restore: {type: 'boolean'}, url: {type: 'string', description: 'Optional HTTP interface served by this process: http://127.0.0.1:<port>/. Availability is established by the application, not by successful spawn.'},
    recipient: {...recipientSchema, description: `Optional service-owned JSONL endpoint: {root,entry,limits:{calls,steps,concurrency,timeout}}. Only finite prepared exports. ${processProtocol} Reattached to a fresh process on confirmed orderly restoration. Each message starts separately bounded work; no owner credentials are exposed. Do not also call connect_service.`}},
    required: ['name', 'command'], additionalProperties: false}, output: {type: 'object'} }

// Assembly connects retained service intent to the two concrete host facilities.
// The web API invokes Machine admission, never a Tool implementation directly.
export class Hosting {
  readonly services: Services
  readonly schedules: Schedules
  readonly connections: ServiceConnections
  readonly bindings: readonly Binding[]
  readonly resource: Resource
  readonly scheduleResource: Resource

  constructor(machine: Machine, clock: Clock, workspace?: Workspace, environment: Readonly<Record<string, string>> = {}, grants?: readonly string[]) {
    if (!machine.state) throw new Error('Hosting requires persistent state')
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
      const composition = readComposition(ref => graph.memory.get(ref), graph.root)
      return htmlFiles(readResources(ref => graph.memory.get(ref), composition.definition.resources ?? []), index)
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
      const decoded = {...configuration, ...(isObject(recipient) && isReference(recipient.root!) ? {recipient: {...recipient, root: recipient.root.$ref}} : {})}
      validateInput(native, decoded)
      return decoded as {command: string; args?: string[]; cwd?: string; url?: string; recipient?: Recipient}
    }
    if (workspace) drivers.push({ name: 'process', version: address({implementation: 'process-service-v1', workspace: workspace.version, environment, grants: grants ?? null, bytes: processIOBytes, inputBytes: processIOBytes, diagnostics: 1024, io: true, definition: native}), recoverable: false,
      validate: async configuration => {
        const args = processConfiguration(configuration)
        if (args.recipient) {
          this.connections.validate(args.recipient)
        }
        if (!args.command || args.command.includes('\0') || args.args?.some(arg => arg.includes('\0'))) throw new Error('Invalid process command')
        if (args.url) {
          const url = new URL(args.url)
          if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) throw new Error('Service UI must use a loopback HTTP URL')
        }
        await workspace.directory(args.cwd ?? '.')
      },
      start: async (id, configuration, signal) => {
        const args = processConfiguration(configuration)
        const cwd = await workspace.directory(args.cwd ?? '.')
        let diagnostics = ''
        const process = new Process({command: args.command, ...(args.args ? {args: args.args} : {}), cwd, timeout: null, bytes: processIOBytes, inputBytes: processIOBytes}, environment, clock,
          async fragment => { if (fragment.stream === 'stderr') diagnostics = (diagnostics + fragment.text).slice(-1024) })
        try {
          await process.ready
          const handle: ServiceHandle = {read: () => {
            const {stdout, stderr, cursor: _, more: __, ...observation} = process.read()
            return {...observation, stdout: stdout.slice(0, 1024), stderr: diagnostics,
              ...(args.url && !process.finished ? {url: args.url} : {})}
          }, io: {
            bytes: processIOBytes,
            read: async (signal, cursor = process.cursor) => {
              for (;;) {
                const page = await process.observe(cursor, 30000, signal)
                if (page.cursor !== cursor || page.state === 'exited') return {cursor: page.cursor, content: page, closed: page.state === 'exited' && !page.more}
              }
            },
            acknowledge: cursor => process.discard(cursor),
            write: (chars, end, signal) => process.write(chars, end, signal),
          }, done: process.done.then(() => {
            const result = process.read()
            if (result.exitCode !== 0 || result.truncated) throw new Error(result.truncated ? 'Service output limit reached' : `Service exited with ${result.signal ?? result.exitCode}`)
          }),
            close: async () => { await process.stop(); await process.done }}
          if (args.recipient) this.connections.attach(id, handle.io!, signal, args.recipient)
          return handle
        } catch (error) { await process.stop(); await process.done.catch(() => {}); throw error }
      },
    })
    this.services = new Services(machine.state, drivers)
    const connectName = 'connect_service'
    this.connections = new ServiceConnections(machine, this.services, connectName, clock, grants)
    this.schedules = new Schedules(machine, clock)
    const start = (definition: ToolDefinition, driver: string): Binding => ({id: definition.name,
      version: address({implementation: 'hosting-v1', definition, driver: drivers.find(item => item.name === driver)!.version}),
      tool: {definition, observe: callId => {
        const service = this.services.observe(callId)
        return driver === 'process' && isObject(service) && typeof service.id === 'string'
          ? {...service, io: this.connections.observe(service.id)} : service
      }, execute: async (input, call) => {
        validateInput(definition, input)
        call.signal.throwIfAborted()
        const configuration = input as {name: string; restore?: boolean}
        let retained: Json
        // Reuse driver validation before admission. This phase has no launch or
        // journal effect; failures during service admission still propagate.
        try {
          retained = driver === 'http' ? {...input as Record<string, Json>, root: reference((input as {root: string}).root)} : input as Json
          if (driver === 'process' && isObject(input) && input.recipient !== undefined) {
            const recipient = input.recipient as Recipient
            await this.connections.authorize(recipient, call.id)
            if ('execution' in recipient) throw new Error('A service-owned recipient must be a finite installed export')
            retained = {...input, recipient: {...recipient, root: reference(recipient.root)}} as Json
          }
          await drivers.find(item => item.name === driver)!.validate(retained)
        } catch (error) {
          call.signal.throwIfAborted()
          return {isError: true, content: {error: error instanceof Error ? error.message : 'Invalid service configuration'}}
        }
        const record = await this.services.start(configuration.name, driver, retained, configuration.restore ?? driver === 'http', call.id, call.signal)
        return {isError: record.status !== 'running', content: record}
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
    this.bindings = [start(web, 'http'), ...(workspace ? [start(native, 'process')] : []),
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
