import {realpath} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import type {ContentReader} from '../../machine/memory/retained.ts'
import type {HistorySource} from '../../machine/history-source.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import {prepareAttachments, publishAttachments} from './attachments.ts'
import {retainObservation} from './observations.ts'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {PROTOCOL_VERSION, RequestError, type ClientConnection, type RequestPermissionResponse} from '@agentclientprotocol/sdk'
import {Resource} from '../../machine/resource.ts'
import {address, encode, immutable, type Json} from '../../machine/memory/value.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Schema} from '../../machine/control/tool-definition.ts'
import type {Port,Message} from '../../machine/ports/port.ts'
import type {ComponentState, ComponentOrigin} from '../contracts.ts'
import type {ProcessResource, Launch, ProcessHandle} from '../../machine/computer.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Environment} from '../../machine/secrets.ts'
import {computerTextAccess, computerWorkspaceAccess, hostComputerAccess, ProcessAbsent, type CommandComputer} from '../computer/contract.ts'
import {ACPToolBridge,delegatedTools} from './mcp.ts'
import {ACPFiles} from './files.ts'
import {ACPTerminals} from './terminals.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {verifyACPRuntime, acpTimeout, acpReuseAllowance, acpProcessLifetime, type ACPConfiguration, type ACPRuntime} from './configuration.ts'
import {ACPDeadline} from './deadline.ts'
import {ACPTransport} from './transport.ts'
import {ACPConnection} from './connection.ts'
import {readACPSessionOperation, acpSessionConfiguration, acpSessionInputBytes, acpSessionPrompt, acpSessionSettings, promptContent, type ACPSessionMetadata, type ACPSessionOperation} from './session.ts'
import {elicitationRequest, permissionRequest} from './interaction.ts'
import {readInteractionAnswer, readInteractionRequest, type InteractionAnswer, type InteractionRequest} from '../../machine/ui/interaction.ts'
import {terminalControl} from '../../adapters/terminal/control.ts'
import {terminalAuthentication, authenticationObservation} from './authentication.ts'
import {isReference, reference, type Reference} from '../../machine/memory/memory.ts'
import {listNativeSessions, NativeSessionScan, readNativeHistory, nativeReferenceSchema, readNativeSession, type NativeSessionReference, type NativeSessionPage} from './inventory.ts'
import {TranscriptWriter, appendTranscript} from './transcript.ts'
import {historyReadSchema, readHistoryValue, type HistoryRead} from '../../machine/history-read.ts'
import {ACPReports, acpMessageContent} from './presentation.ts'
import {retainFile} from '../../machine/files.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'

const inherited = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT']
const cancelled: RequestPermissionResponse = {outcome: {outcome: 'cancelled'}}
type Association = {implementation: string; native: string | null; pending: string | null; processes?: string[]; owner?: string;
  scope?: string; cwd?: string; thread?: string; imported?: Reference; transcript?: Reference; workspace?: string; restorable?: boolean
  interrupted?: string}
type ACPComputer = ProcessResource & CommandComputer & {directory(path: string): Promise<string>; readonly sandboxed: false}

// A concrete runtime profile pins its bridge and resolves paths in its original
// host scope. It supplies no execution owner, session store or retry policy.
export type ACPExecution = Readonly<{
  identity: string
  embeddedResources?: readonly ('text' | 'blob')[]
  file?(path: string, signal: AbortSignal): Promise<string>
  home(path: string, signal: AbortSignal): Promise<string>
  // The reviewed runtime this use starts: the configured one, or what its
  // owner accepted in its place. Launch starts exactly that runtime.
  verify(configuration: ACPConfiguration, signal: AbortSignal): Promise<ACPRuntime>
  launch(configuration: ACPConfiguration, runtime: ACPRuntime, cwd: string, signal: AbortSignal, limits?: Readonly<{inputBytes: number; bytes: number}>): Promise<Readonly<{launch: Launch; environment: Environment}>>
}>

function acceptsComputer(resource: ProcessResource): resource is ACPComputer {
  return ['berry.process.environment', 'berry.workspace'].every(name => resource.interfaces.some(item => item.name === name && item.version === 1))
    && resource.interfaces.some(item => ['berry.durable-local-process', 'berry.durable-host-process'].includes(item.name) && item.version === 1)
    && 'own' in resource && typeof resource.own === 'function' && 'attach' in resource && typeof resource.attach === 'function'
    && 'directory' in resource && typeof resource.directory === 'function' && 'sandboxed' in resource && resource.sandboxed === false
    && 'durable' in resource && resource.durable === true && 'platform' in resource && typeof resource.platform === 'string'
}

// This resource owns native continuity and live connections. State holds its
// exclusive native-session claim; Control still owns calls, outcomes and Ports.
export class ACPResource extends Resource {
  readonly version: string
  readonly interfaces = Object.freeze([Object.freeze({name: 'berry.acp.text', version: 1}), Object.freeze({name: 'berry.acp.sessions', version: 1})])
  readonly #computer: ACPComputer
  readonly #configuration: ACPConfiguration
  readonly #workspace: string
  readonly #state: ComponentState
  readonly #execution: ACPExecution | undefined
  readonly #lifetime = new AbortController()
  readonly #uses = new Map<string, Promise<ToolResult>>()
  readonly #connections = new Map<string, ACPConnection>()
  readonly #terminals = new Map<string, ReturnType<typeof terminalControl>>()
  readonly #clock: Clock | undefined
  readonly #files: Workspace | undefined
  readonly #retain: ((value: Json) => Promise<string>) | undefined
  readonly #sessions: boolean
  readonly #scope: string
  readonly #origin: ComponentOrigin | undefined
  #background: {controller: AbortController; done: ReturnType<typeof Promise.withResolvers<void>>} | undefined
  #discovery: ReturnType<typeof Promise.withResolvers<void>> | undefined
  #scan: {id: string; connection: NativeSessionScan; timer?: ReturnType<typeof setTimeout>} | undefined
  readonly terminalChannel: HostChannel
  #cleanupFailed = false
  constructor(component: string, computer: ProcessResource, configuration: ACPConfiguration, workspace: string, state: ComponentState, execution?: ACPExecution, clock?: Clock, files?: Workspace, retain?: (value: Json) => Promise<string>, provenance?: Readonly<{scope: string; origin?: ComponentOrigin; sessions?: boolean}>) {
    super(component, 'acp', address({component, computer: computer.identity, configuration, ...(execution ? {execution: execution.identity} : {})}))
    if (!acceptsComputer(computer) || computer.platform !== configuration.runtime.candidate.platform)
      throw new Error('ACP requires a durable local Computer in the reviewed host scope; this profile does not translate sandbox paths')
    this.#computer = computer; this.#configuration = immutable(configuration); this.#workspace = workspace; this.#state = state; this.#execution = execution
    this.#clock=clock; this.#files=files; this.#retain=retain
    this.#scope = provenance?.scope ?? address({platform: computer.platform, home: configuration.home, profile: configuration.runtime.candidate.profile})
    this.#origin = provenance?.origin
    this.#sessions = provenance?.sessions !== false
    this.terminalChannel={name:'terminal-'+address(component).slice(7,31),read:async()=>({}),subscribe:async function*(){yield {}},send:async(value,signal)=>{
      signal.throwIfAborted()
      if(!isObject(value) || !hasKeys(value,['use','command']) || typeof value.use!=='string' || !isObject(value.command))throw new Error('Invalid terminal request')
      const terminal=this.#terminals.get(value.use)
      if(!terminal)throw new Error('This terminal is no longer available. No process was opened.')
      return value.command.operation==='read' && hasKeys(value.command,['operation']) ? terminal.read() : terminal.send(value.command)
    }}
    this.version = address({implementation: 'acp-text-v1-sdk-1.7.0', resource: this.identity, computer: computer.version})
  }
  get binding(): Binding {
    const name = this.component + '.prompt'
    return {id: name, version: this.version,
      port: {input: true, output: true, limits: {messages: 1024, bytes: 3 * 1048576, pending: 32}},
      tool: {definition: {name, description: 'Send one text turn to the explicitly configured native ACP harness. Omit session only for a new native session. Continue using the ACP session ID returned by this Tool, never an arbitrary native ID. Read original events and answer acp.permission through this call Port. Loss leaves the effects of that turn unknown and no prompt is retried; once its process is stopped, the same session continues on its next use. The harness uses its own profile and host-account access, not an OS sandbox.',
        input: {type: 'object', properties: {text: {type: 'string'}, session: {type: 'string'}}, required: ['text'], additionalProperties: false}},
      execute: (args, call) => this.#execute(args, call),
      recover: (args, call) => this.#recover(call.id, isObject(args) && typeof args.session === 'string' ? args.session : call.id)}}
  }
  get sessionBinding(): Binding {
    return this.#sessionBinding()
  }
  get sessionsBinding(): Binding {
    const name = this.component + '.sessions'
    return {id: name, version: address({implementation: 'acp-sessions-v1', resource: this.identity, scope: this.#scope}), tool: {
      definition: {name, description: 'List one bounded page of native conversations in this exact harness profile, or resolve a listed reference to its existing Berry thread. Uses ACP without creating a session, prompting or granting Tools. Follow returned cursors for coverage; native order and timestamps are not guaranteed. A listed reference grants no continuation authority.', input: {oneOf: [
        {type: 'object', properties: {operation: {const: 'list'}, cwd: {type: 'string'}, cursor: nativeReferenceSchema}, required: ['operation'], additionalProperties: false},
        {type: 'object', properties: {operation: {const: 'resolve'}, native: nativeReferenceSchema}, required: ['operation', 'native'], additionalProperties: false},
      ]}}, execute: (args, call) => this.#sessionsPage(args, call), recover: (_args, call) => this.#recover(call.id),
    }}
  }
  async #sessionsPage(args: unknown, call: Readonly<{id: string; signal: AbortSignal; memory?: ContentReader; beforeLaunch?: () => Promise<void>}>): Promise<ToolResult> {
        await this.#yieldBackground()
        if (!isObject(args)) throw new Error('Invalid session discovery operation')
        if (args.operation === 'resolve' && hasKeys(args, ['operation', 'native'])) {
          const native = await readNativeSession(args.native as Reference, call.memory, this.component, this.#scope)
          return {isError: false, content: {source: this.component, scope: this.#scope, ...await this.#findNative(native, call.signal)}}
        }
        if (args.operation !== 'list' || !hasKeys(args, ['operation'], ['cwd', 'cursor']) || args.cwd !== undefined && (typeof args.cwd !== 'string' || !args.cwd || args.cwd.length > 8192)) throw new Error('Invalid session discovery request')
        if (!this.#retain) throw new Error('Session discovery requires retained Content')
        if (this.#discovery) throw new Error('Session discovery is already in progress for this source')
        const discovery = this.#discovery = Promise.withResolvers<void>()
        const signal = AbortSignal.any([call.signal, this.#lifetime.signal, AbortSignal.timeout(60000)]), config = this.#configuration
        let cursor: string | undefined
        let scan = this.#scan, owned = false
        try {
          if (args.cursor !== undefined) {
            if (!isReference(args.cursor as Json) || !call.memory) throw new Error('A captured discovery cursor is required')
            const held = await call.memory.get((args.cursor as Reference).$ref)
            if (!isObject(held) || held.source !== this.component || held.scope !== this.#scope || held.implementation !== this.sessionsBinding.version
              || held.cwd !== (args.cwd ?? null) || held.cursor !== null && typeof held.cursor !== 'string') throw new Error('Session cursor expired or belongs to another query')
            if (!scan?.connection.available || held.scan !== scan.id) throw new Error('Session cursor expired; start a new discovery read')
            owned = true
            clearTimeout(scan.timer)
            if (Array.isArray(held.remaining) && held.remaining.length) {
              if (held.remaining.length > 512 || !isObject(held.capabilities) || ['list', 'load', 'resume'].some(key => typeof (held.capabilities as Record<string, Json>)[key] !== 'boolean')
                || held.remaining.some(item => !isObject(item) || !isReference(item.session as Json) || typeof item.cwd !== 'string')) throw new Error('Invalid retained session page')
              return await this.#inventoryPage({items: held.remaining as NativeSessionPage['items'], capabilities: {list: held.capabilities.list === true, load: held.capabilities.load === true, resume: held.capabilities.resume === true}, complete: held.cursor === null, supported: true,
                ...(typeof held.cursor === 'string' ? {next: held.cursor} : {})}, args.cwd as string | undefined, scan.id)
            }
            if (typeof held.cursor !== 'string') throw new Error('This discovery page has no continuation')
            cursor = held.cursor
          }
          if (args.cursor === undefined) {
            owned = true
            if (scan) {clearTimeout(scan.timer); await scan.connection.close(); this.#scan = undefined}
            const cwd = await this.#computer.directory(config.cwd)
            const home = this.#execution ? await this.#execution.home(config.home, signal) : await realpath(config.home)
            if (cwd !== config.cwd || home !== config.home) throw new Error('ACP directory changed')
            const runtime = await this.#verify(config, signal)
            const limits = {inputBytes: 65536, bytes: 8 * 1048576}
            const selected = this.#execution ? await this.#execution.launch(config, runtime, cwd, signal, limits)
              : {launch: {command: config.runtime.candidate.path, args: config.runtime.candidate.args, cwd, timeout: 60000, ...limits, inheritEnvironment: inherited}, environment: [{name: 'HOME', value: config.home}, {name: 'USERPROFILE', value: config.home}]}
            const process = await this.#computer.own(call.id, {...selected.launch, timeout: 300000}, selected.environment, signal)
            scan = this.#scan = {id: randomUUID(), connection: new NativeSessionScan(process,
              AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(300000)]))}
          }
          if (!scan) throw new Error('Session cursor expired; start a new discovery read')
          clearTimeout(scan.timer)
          const page = await scan.connection.list(signal, this.component, this.#scope, this.#retain,
            {...(args.cwd === undefined ? {} : {cwd: args.cwd as string}), ...(cursor === undefined ? {} : {cursor})})
          return await this.#inventoryPage(page, args.cwd as string | undefined, scan.id)
        } catch (error) {
          if (owned && scan) {clearTimeout(scan.timer); await scan.connection.close(); if (this.#scan === scan) this.#scan = undefined}
          throw error
        } finally {this.#discovery = undefined; discovery.resolve()}
  }
  #verify(config: ACPConfiguration, signal: AbortSignal): Promise<ACPRuntime> {
    return this.#execution ? this.#execution.verify(config, signal) : verifyACPRuntime(config, this.#workspace, signal)
  }
  get historyBinding(): Binding {
    const name = this.component + '.history'
    return {id: name, version: address({implementation: 'acp-history-v1', resource: this.identity, scope: this.#scope}), tool: {
      definition: {name, description: 'Capture the original selected native conversation through ACP session/load, or read bounded pages from its returned transcript using transcript and read. Requires this separate history grant. Capture requires an approved original project directory. No conversation thread, prompt, tool access or navigation is created. Coverage describes this replay only; partial/unavailable is not an empty or complete archive.',
        input: {oneOf: [
          {type: 'object', properties: {native: nativeReferenceSchema}, required: ['native'], additionalProperties: false},
          {type: 'object', properties: {native: nativeReferenceSchema, transcript: nativeReferenceSchema, read: historyReadSchema}, required: ['native', 'transcript', 'read'], additionalProperties: false},
        ]}},
      execute: async (args, call) => {
        if (!isObject(args) || !hasKeys(args, ['native'], ['transcript', 'read']) || !this.#retain) throw new Error('History reading requires a captured native reference and retained Content')
        const selected = args.native as Reference, native = await readNativeSession(selected, call.memory, this.component, this.#scope)
        if (args.transcript !== undefined || args.read !== undefined) {
          const transcript = args.transcript as Json
          if (!isReference(transcript) || !isObject(args.read) || !call.memory) throw new Error('Transcript and read must be supplied together')
          const receipt = (await this.#state.get('history-captures', transcript.$ref)).value
          if (!isObject(receipt) || receipt.native !== selected.$ref) throw new Error('Transcript was not captured by this source for the selected native session')
          const page = await readHistoryValue(call.memory, transcript, args.read as HistoryRead, transcript)
          call.signal.throwIfAborted()
          return {isError: false, content: {source: this.component, cwd: native.cwd, ...page}}
        }
        const association = await this.#findNative(native, call.signal)
        if (association.pending) throw new Error('The original native conversation has an operation in progress; no competing replay was opened')
        return this.#readNative(call, native.cwd, 64 * 1048576, async (process, signal) => {
          const captured = await readNativeHistory(process, signal, native, selected, call.id, this.#retain!)
          const receipt = await this.#state.get('history-captures', captured.transcript.$ref)
          await this.#state.set('history-captures', captured.transcript.$ref, receipt.version, {native: selected.$ref, transcript: captured.transcript}, call.signal)
          return {isError: false, content: {source: this.component, native: selected, cwd: native.cwd, ...captured}}
        })
      }, recover: (_args, call) => this.#recover(call.id),
    }}
  }
  async #readNative<T>(call: Readonly<{id: string; signal: AbortSignal; beforeLaunch?: () => Promise<void>}>, directory: string, bytes: number,
    read: (process: ProcessHandle, signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!call.beforeLaunch) await this.#yieldBackground()
    if (this.#discovery) throw new Error('Native source reading is already in progress')
    const discovery = this.#discovery = Promise.withResolvers<void>()
    const signal = AbortSignal.any([call.signal, this.#lifetime.signal, AbortSignal.timeout(60000)]), config = this.#configuration
    try {
      const project = await computerWorkspaceAccess(this.#computer)?.workspace(directory, signal)
      const cwd = await (project ?? this.#computer).directory(directory)
      const home = this.#execution ? await this.#execution.home(config.home, signal) : await realpath(config.home)
      if (cwd !== directory || home !== config.home) throw new Error('ACP directory changed')
      const runtime = await this.#verify(config, signal)
      const limits = {inputBytes: 65536, bytes}
      const selected = this.#execution ? await this.#execution.launch(config, runtime, cwd, signal, limits)
        : {launch: {command: config.runtime.candidate.path, args: config.runtime.candidate.args, cwd, timeout: 60000, ...limits, inheritEnvironment: inherited}, environment: [{name: 'HOME', value: config.home}, {name: 'USERPROFILE', value: config.home}]}
      await call.beforeLaunch?.()
      const process = await this.#computer.own(call.id, {...selected.launch, timeout: 60000}, selected.environment, signal)
      return await read(process, signal)
    } finally {if (this.#discovery === discovery) this.#discovery = undefined; discovery.resolve()}
  }
  historySource(memory: ContentReader): HistorySource {
    const run = async <T>(operation: (call: {id: string; signal: AbortSignal; memory: ContentReader; beforeLaunch: () => Promise<void>}) => Promise<T>, signal: AbortSignal) => {
      if (this.#background || this.#uses.size || this.#discovery || this.#scan?.connection.available) throw new Error('Native conversation is active; background capture will wait')
      const background = this.#background = {controller: new AbortController(), done: Promise.withResolvers<void>()}
      const combined = AbortSignal.any([signal, background.controller.signal, this.#lifetime.signal])
      try {
        let held = await this.#state.get('history-worker', 'operation')
        if (typeof held.value === 'string') {
          await this.#recover(held.value)
          held = await this.#state.set('history-worker', 'operation', held.version, null, combined)
        }
        const id = 'history:' + randomUUID()
        let launched = false
        const beforeLaunch = async () => {
          combined.throwIfAborted()
          held = await this.#state.set('history-worker', 'operation', held.version, id, combined)
          launched = true
        }
        try {return await operation({id, signal: combined, memory, beforeLaunch})}
        finally {
          // The same owner is retired before its receipt is released. Reopening
          // reconciles a lost acknowledgement without relaunching that process.
          if (launched) {
            await this.#recover(id)
            await this.#state.set('history-worker', 'operation', held.version, null)
          }
        }
      } finally {if (this.#background === background) this.#background = undefined; background.done.resolve()}
    }
    return {id: this.component, identity: this.identity,
      list: async (cursor, signal) => {
        signal.throwIfAborted()
        let inventory: Reference, after = 0, page: NativeSessionPage
        if (cursor) {
          const held = await memory.get(cursor.$ref)
          if (!isObject(held) || held.type !== 'acp.history.inventory-cursor' || held.source !== this.identity
            || held.inventory === undefined || !isReference(held.inventory) || !Number.isSafeInteger(held.after) || Number(held.after) < 0)
            throw new Error('Automatic inventory cursor belongs to another source')
          inventory = held.inventory; after = Number(held.after)
          const captured = await memory.get(inventory.$ref)
          if (!isObject(captured) || captured.type !== 'acp.history.inventory' || captured.source !== this.identity
            || !isObject(captured.page) || !Array.isArray(captured.page.items)) throw new Error('Original automatic inventory is unavailable')
          page = captured.page as unknown as NativeSessionPage
        } else {
          page = await run(call => this.#readNative(call, this.#configuration.cwd, 8 * 1048576,
            (process, signal) => listNativeSessions(process, signal, this.component, this.#scope, this.#retain!)), signal)
          inventory = reference(await this.#retain!({type: 'acp.history.inventory', source: this.identity, page}))
        }
        if (after > page.items.length || page.items.length > 4096) throw new Error('Automatic inventory cursor is outside its snapshot')
        const items = page.items.slice(after, after + 32), more = after + items.length < page.items.length
        return {items, supported: page.supported, complete: page.complete && !more,
          ...(more ? {cursor: reference(await this.#retain!({type: 'acp.history.inventory-cursor', source: this.identity,
            inventory, after: after + items.length}))} : {})}
      },
      capture: (selected, signal) => run(async call => {
        const native = await readNativeSession(selected, memory, this.component, this.#scope)
        if ((await this.#findNative(native, call.signal)).pending) throw new Error('Original native conversation is active')
        return this.#readNative(call, native.cwd, 64 * 1048576, async (process, signal) => {
          const captured = await readNativeHistory(process, signal, native, selected, call.id, this.#retain!)
          const held = await this.#state.get('history-captures', captured.transcript.$ref)
          await this.#state.set('history-captures', captured.transcript.$ref, held.version, {native: selected.$ref, transcript: captured.transcript}, signal)
          return captured
        })
      }, signal)}
  }
  async #yieldBackground(): Promise<void> {
    if (!this.#background) return
    const background = this.#background
    background.controller.abort(new Error('Foreground native work takes priority'))
    await background.done.promise
  }
  async #inventoryPage(page: NativeSessionPage, cwd: string | undefined, scanId: string): Promise<ToolResult> {
    const items = page.items.slice(0, 32), remaining = page.items.slice(32), more = remaining.length > 0 || !!page.next
    const scan = this.#scan
    if (scan?.id !== scanId) throw new Error('Session cursor expired; start a new discovery read')
    clearTimeout(scan.timer)
    if (more) {
      scan.timer = setTimeout(() => {void scan.connection.close().catch(() => {this.#cleanupFailed = true})}, 60000)
      scan.timer.unref()
    } else {await scan.connection.close(); this.#scan = undefined}
    return {isError: false, content: {source: this.component, scope: this.#scope, capabilities: page.capabilities,
      items, supported: page.supported, complete: page.complete && !more,
      ...(more ? {cursor: reference(await this.#retain!({source: this.component, scope: this.#scope, implementation: this.sessionsBinding.version,
        scan: scanId, cwd: cwd ?? null, cursor: page.next ?? null, remaining, capabilities: page.capabilities}))} : {})}}
  }
  async #findNative(native: NativeSessionReference, signal: AbortSignal): Promise<{session?: string; thread?: string; pending?: boolean}> {
    signal.throwIfAborted()
    const indexed = (await this.#state.get('native-sessions', address([native.scope, native.nativeId]))).value
    const read = async (session: string) => {
      signal.throwIfAborted()
      const record = (await this.#state.get('sessions', session)).value
      if (!isObject(record) || record.native !== native.nativeId || record.scope !== undefined && record.scope !== native.scope) return undefined
      if ((record.cwd ?? this.#configuration.cwd) !== native.cwd) throw new Error('Native session has a different retained directory')
      const thread = typeof record.thread === 'string' ? record.thread : (await this.#origin?.(session))?.thread
      return {session, ...(thread ? {thread} : {}), pending: record.pending !== null}
    }
    if (isObject(indexed) && typeof indexed.session === 'string') {
      const found = await read(indexed.session)
      if (!found) throw new Error('Native association changed')
      return found
    }
    // Pre-discovery associations remain authoritative; absence of an index
    // never permits another writer for a native conversation already in Berry.
    let after: string | undefined
    for (;;) {
      const keys = this.#state.keys('sessions', undefined, after, 128)
      for (const session of keys) {const found = await read(session); if (found) return found}
      if (keys.length < 128) return {}
      after = keys.at(-1)
    }
  }
  async #claimNative(native: string, session: string, signal: AbortSignal) {
    const key = address([this.#scope, native]), original = await this.#state.get('native-sessions', key)
    if (original.version) {
      if (!isObject(original.value) || original.value.session !== session) throw new Error('This native session already belongs to another Berry thread')
      return
    }
    await this.#state.set('native-sessions', key, original.version, {session}, signal)
  }
  #sessionBinding(): Binding {
    const {interaction: interactive, authentication: connected, workspace: operating, tools: delegated, attachments} = this.#configuration.session
    const name = this.component + '.session'
    const read=(args:unknown):ACPSessionOperation=>{
      if(!delegated)return readACPSessionOperation(args)
      if(!isObject(args))throw new Error('ACP delegation requires captured Tool definitions')
      const {tools,...operation}=args
      return {...readACPSessionOperation(operation),tools:delegatedTools(tools)}
    }
    const configuration = {type: 'array' as const, maxItems: 32, items: {type: 'object' as const, properties: {id: {type: 'string' as const},
      value: {oneOf: [{type: 'string' as const}, {type: 'boolean' as const}]}, declaration: {type: 'string' as const}}, required: ['id', 'value', 'declaration'], additionalProperties: false}}
    return {id: name, version: address({implementation: 'acp-session-v2-sdk-1.7.0-mcp-1.30.1', resource: this.identity, computer: this.#computer.version,
      ...(attachments ? {workspace: this.#files?.version ?? null} : {}),
      ...(delegated ? {worker:address(readFileSync(new URL('../../adapters/mcp/delegation-worker.ts',import.meta.url),'utf8'))} : {})}),
      port: {input: true, output: true, limits: {messages: 1024, bytes: 12 * 1048576, pending: 32}},
      tool: {...(attachments && (!this.#files || !this.#retain) ? {unavailable: 'File delivery requires a supplied workspace and Content writer'} : {}), definition: {name,
        description: 'Inspect, configure or prompt the explicitly selected ACP session. Inspect opens or loads native metadata without inference. Configure requires the exact returned revision and a declared choice. Pass the returned configuration into subsequent operations to request the same settings even when the native process does not persist them; changed declarations refuse before inference. Prompt accepts Berry text or content parts; unsupported attachments refuse the whole prompt. Continue only with the returned ACP session ID. Read original events and answer acp.permission through this Port. The effects of an interrupted turn stay unknown and are never retried; once its processes are confirmed stopped, the same session continues on its next use. The native harness uses its own host profile, not an OS sandbox.' + (interactive ? ' Also answer bounded acp.interaction events with their exact request ID and validated user answer. Form and external HTTPS consent are negotiated on this connection; consent does not establish external completion.' : '') + (connected ? ' Native sign-in is offered only after an explicit authentication-required response before session creation; no prompt is repeated. Request-scoped questions must match an actual pending protocol request.' : '') + (operating ? ' Negotiated file and terminal callbacks use only this Computer workspace. Terminal handles last for this original use and are released at its end; output retains a bounded UTF-8 tail. Replacing an existing file requires its version observed by a read during this use; changed files refuse. File operations and native reports remain distinct from separately admitted Berry Tools.' : '') + (delegated ? ' Supply only this parent composition’s captured Tool definitions. Read acp.tool_request and invoke the named captured Tool through Control; return its original admitted call ID and outcome with acp.tool_result. Handle acp.tool_cancel by cancelling only that original child call. A scoped MCP endpoint grants no machine administration or arbitrary Tool dispatch. An unknown Tool outcome is never retried for the native session.' : '') + (attachments ? ' Attached files of any size, including explicit scoped Content references, are delivered to the native host as verified workspace files. Native supported text, images and audio keep direct delivery. File links require native tools to interpret; publication never proves document or media understanding.' : ''),
        input: {oneOf: ([
          ...(this.#sessions ? [{type: 'object' as const, properties: {operation: {const: 'open'}, native: nativeReferenceSchema}, required: ['operation', 'native'], additionalProperties: false}] : []),
          {type: 'object', properties: {operation: {const: 'inspect'}, session: {type: 'string'}}, required: ['operation'], additionalProperties: false},
          {type: 'object', properties: {operation: {const: 'prompt'}, session: {type: 'string'}, content: {},
            from: {type: 'object', description: 'The port message this prompt delivers, as received: its id, source and correlation. Where it came from is told to the agent before the content.'}, configuration},
            required: ['operation', 'content'], additionalProperties: false},
          {type: 'object', properties: {operation: {const: 'configure'}, session: {type: 'string'}, revision: {type: 'string'}, id: {type: 'string'}, value: {oneOf: [{type: 'string'}, {type: 'boolean'}]}, configuration},
            required: ['operation', 'session', 'revision', 'id', 'value'], additionalProperties: false},
        ] satisfies Schema[]).map(schema=>delegated ? {...schema,properties:{...schema.properties,tools:{type:'array' as const,items:{},maxItems:1024}},required:[...schema.required,'tools']} : schema)}}, execute: (args, call) => {
          const request = read(args)
          return this.#use('', request.session, call, request)
        }, recover: (args, call) => this.#recover(call.id, read(args).session ?? call.id)}}
  }
  async #recover(id: string, session?: string): Promise<undefined> {
    // A surviving owner may be stopped, never asked to repeat its operation.
    const observed=session ? await this.#state.get('sessions',session) : undefined, association=observed?.value
    const owner = isObject(association) && typeof association.owner === 'string' ? association.owner : id
    const ids=isObject(association) && association.pending===id && Array.isArray(association.processes)
      && association.processes.length<=13 && association.processes.every(value=>typeof value==='string' && ([owner,owner+':authenticated',owner+':mcp:1',owner+':mcp:2',id,id+':login',id+':authenticated',id+':mcp:1',id+':mcp:2'].includes(value) || Array.from({length:8},(_,index)=>id+':terminal:'+(index+1)).includes(value))) ? association.processes as string[] : [id]
    const outcomes=await Promise.allSettled(ids.map(async owner=>{
      let process
      // A claimed owner that never launched holds no native operation.
      try {process=await this.#computer.attach(owner)} catch (error) {if (error instanceof ProcessAbsent) return; throw error}
      await process.stop(); await process.done
      if(process.cleanupFailure)throw new Error('ACP recovery cleanup is unconfirmed')
    }))
    if(outcomes.some(result=>result.status==='rejected'))throw new Error('ACP recovery cleanup is unconfirmed')
    if(session && observed) await this.#interrupted(session, id, observed)
    return undefined
  }
  // Every owned native process is confirmed stopped, so nothing of this use can
  // still run. Its result stays unknown in Control, but the native session is
  // quiescent: the agent's own record restores its context on the next use,
  // which sees what was done. Nothing is repeated by this release.
  async #interrupted(session: string, id: string, observed?: Awaited<ReturnType<ComponentState['get']>>): Promise<void> {
    for (let current = observed ?? await this.#state.get('sessions', session), attempt = 0; ; attempt++) {
      if (!isObject(current.value) || current.value.pending !== id) return
      try {
        await this.#state.set('sessions', session, current.version, {...current.value, pending: null, interrupted: id,
          ...(Array.isArray(current.value.processes) ? {processes: []} : {})})
        return
      } catch (error) {
        // The original use and its recovery may both confirm the same stop.
        if (attempt) throw error
        current = await this.#state.get('sessions', session)
      }
    }
  }
  async close(): Promise<void> {
    this.#lifetime.abort()
    await this.#background?.done.promise
    await Promise.allSettled(this.#uses.values())
    await this.#discovery?.promise
    if (this.#scan) {clearTimeout(this.#scan.timer); await this.#scan.connection.close(); this.#scan = undefined}
    const connections = await Promise.allSettled([...this.#connections.values()].map(connection => connection.close()))
    this.#connections.clear()
    if (connections.some(result => result.status === 'rejected')) this.#cleanupFailed = true
    if (this.#cleanupFailed) throw new Error('ACP process cleanup is unconfirmed')
  }
  #execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    if (!isObject(args) || !hasKeys(args, ['text'], ['session']) || typeof args.text !== 'string' || !args.text.trim()
      || Buffer.byteLength(args.text) > 65536 || (args.session !== undefined && (typeof args.session !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,256}$/.test(args.session))))
      return Promise.reject(new Error('ACP requires nonempty text up to 64 KiB and an optional exact ACP session ID'))
    return this.#use(args.text, args.session as string | undefined, call)
  }
  #use(text: string, previous: string | undefined, call: Parameters<Tool['execute']>[1], request?: ACPSessionOperation): Promise<ToolResult> {
    this.#lifetime.signal.throwIfAborted()
    if (!call.port || this.#uses.size >= 4 || this.#uses.has(call.id)) return Promise.reject(new Error('ACP requires a duplex call Port and an available turn slot'))
    const work = this.#turn(text, previous, call, call.port, request)
    this.#uses.set(call.id, work)
    void work.finally(() => this.#uses.delete(call.id)).catch(() => {})
    return work
  }
  async #turn(text: string, previous: string | undefined, call: Parameters<Tool['execute']>[1], port: Port, request?: ACPSessionOperation): Promise<ToolResult> {
    await this.#yieldBackground()
    const config = this.#configuration, session = previous ?? call.id
    const connected = request !== undefined
    const interactive = connected && config.session.interaction, authenticate = connected && config.session.authentication
    const operating = connected && config.session.workspace, attachments = connected && config.session.attachments
    const embeddedBlob = this.#execution?.embeddedResources?.includes('blob') ?? true
    const implementation = request ? this.sessionBinding.version : this.version
    let metadata: ACPSessionMetadata = {}
    let modeUpdates = 0
    const retainMetadata = (response: ACPSessionMetadata) => {
      metadata = {...metadata, ...(response.configOptions != null ? {configOptions: response.configOptions} : {}), ...(response.modes ? {modes: response.modes} : {})}
    }
    const deadline = config.timeouts ? new ACPDeadline(config.timeouts, () => performance.now()) : undefined
    const signal = AbortSignal.any([call.signal, this.#lifetime.signal, AbortSignal.timeout(acpTimeout(config)), ...(deadline ? [deadline.signal] : [])])
    let connection: ClientConnection | undefined, transport: ACPTransport | undefined, native: string | undefined
    let retained: ACPConnection | undefined, keep = false, retainedIdle = false
    let login: ProcessHandle | undefined, files: ACPFiles | undefined, terminals: ACPTerminals | undefined, mcp:ACPToolBridge|undefined
    let prompted = false
    let claimAttempted = false
    let sessionDispatched = false
    let transcript: TranscriptWriter | undefined, transcriptReference: Reference | undefined
    let phase: 'setup' | 'history' | 'turn' | 'finished' = 'setup'
    let opening = false, openingSession: string | undefined
    let tail = Promise.resolve(), queued = 0, count = 0, bytes = 0, omitted = 0, answer = '', questions = 0, permissionNumber = 0
    let failed = false, cancelling = false, cancellationTimer: ReturnType<typeof setTimeout> | undefined
    const admissionEnd = new AbortController()
    const admissionSignal = AbortSignal.any([this.#lifetime.signal, admissionEnd.signal])
    let operation = 'validate directories', failureReason = '', interrupted = false
    // The turn's own failure, kept so a failed cleanup reports it instead of replacing it.
    let failure: Error | undefined
    // The person knows this agent by the name they added it under, not its bridge package.
    const agentTitle = config.runtime.candidate.title
    let interactions = 0
    const links = new Set<string>()
    const stop = (reason: string, force = false) => {
      failed = true; failureReason ||= reason
      // The parent Port closes on cancellation. Keep the original protocol
      // alive for its finite cooperative grace, including the cancel write.
      if (!cancelling || force) connection?.close(new Error('ACP connection refused or incomplete'))
    }
    // The call Port is finite. Protocol events (questions, callbacks, results)
    // may use all of it. Native observations stop being recorded before that
    // reserve and the turn continues; the reply text stays in the result.
    const allowance = {records: 1000, bytes: (request ? 11 : 2.5) * 1048576}
    const observing = {records: 900, bytes: (request ? 9 : 2) * 1048576}
    const admit = (content: Json): Promise<void> => {
      bytes += Buffer.byteLength(encode(content))
      if (++count > allowance.records || ++queued > 32 || bytes > allowance.bytes) {stop('event allowance exceeded'); return Promise.reject(new Error('ACP event allowance exceeded'))}
      const id = 'acp-' + count
      const pending = tail.then(async () => {
        let abort: () => void = () => {}
        try {
          admissionSignal.throwIfAborted()
          await Promise.race([port.emit({id, kind: 'message', content}), new Promise<never>((_, reject) => {
            abort = () => reject(new Error('ACP event admission was interrupted'))
            admissionSignal.addEventListener('abort', abort, {once: true})
          })])
        } finally {admissionSignal.removeEventListener('abort', abort); queued--}
      })
      tail = pending
      void pending.catch(() => stop('event admission failed'))
      return pending
    }
    const observe = (content: Json): Promise<void> => {
      if (count < observing.records && bytes + Buffer.byteLength(encode(content)) <= observing.bytes) return admit(content)
      return omitted++ ? tail : admit({type: 'acp.observations_omitted', phase})
    }
    // Consecutive text chunks of one native message are one observation. Chunk
    // boundaries are transport framing; a record per token would exhaust the
    // Port and History of a long turn. Every other update keeps its own record.
    let streaming: {native: Json; key: string; phase: string; text: string; chunks: number} | undefined
    let holding: ReturnType<typeof setTimeout> | undefined
    const release = (): Promise<void> => {
      clearTimeout(holding); holding = undefined
      if (!streaming) return tail
      const {native, phase, text, chunks} = streaming, original = native as {update: {content: Json}}
      streaming = undefined
      return observe({type: 'acp.update', phase, native: {...native as object, update: {...original.update,
        content: {...original.update.content as object, text}}} as Json, ...(chunks > 1 ? {chunks} : {})})
    }
    const emit = (content: Json): Promise<void> => {void release().catch(() => {}); return admit(content)}
    // Native questions are answered one at a time, in arrival order; a later
    // question waits for the earlier one instead of failing the turn.
    let asking = Promise.resolve()
    const serially = <T>(work: () => Promise<T>): Promise<T> => {
      const next = asking.then(work, work)
      asking = next.then(() => {}, () => {})
      return next
    }
    // One reader owns the original Port when protocol tool callbacks and a human
    // question can overlap. Answers cannot consume each other's messages.
    const incomingEnd=new AbortController(),human:Message[]=[]
    let waiting:((message:Message)=>void)|undefined,incoming:Promise<void>|undefined
    // One outstanding human receive outlives a closed question, so the next
    // question's answer is never consumed by an abandoned wait.
    let pendingAnswer:Promise<Message>|undefined
    const receive=()=>pendingAnswer ??= !request?.tools?.length ? port.receive() : human.length ? Promise.resolve(human.shift()!)
      : new Promise<Message>(resolve=>{if(waiting)throw new Error('A human input receiver is already pending');waiting=resolve})
    if(request?.tools?.length){
      const ended=new Promise<undefined>(resolve=>incomingEnd.signal.addEventListener('abort',()=>resolve(undefined),{once:true}))
      incoming=(async()=>{for(;;){
        const message=await Promise.race([port.receive(),ended]);if(!message)return
        if(isObject(message.content) && message.content.type==='acp.tool_result'){
          if(!mcp || !message.source)throw new Error('MCP answer requires its admitted original sender')
          await mcp.answer(message.content)
        } else if(waiting){const resolve=waiting;waiting=undefined;resolve(message)}
        else if(human.length<16)human.push(message)
        else throw new Error('Human protocol input allowance exceeded')
      }})().catch(()=>{if(!signal.aborted)stop('original callback input or delivery unconfirmed')})
    }
    const cancel = () => {
      if (cancelling) return
      cancelling = true
      if (native && phase === 'turn') void connection?.agent.notify('session/cancel', {sessionId: native}).catch(() => stop('cancellation notification failed'))
      // ACP cancellation is cooperative. Finite grace is not remote completion.
      cancellationTimer ??= setTimeout(() => {admissionEnd.abort(); stop('cancellation grace expired', true)}, 5000)
    }
    // One human question at a time, answered on this call's Port by its exact
    // request ID. An answer that does not fit is refused and the question stays
    // open. Its own allowance or the agent withdrawing it closes only that
    // question; cancellation or the end of the turn closes it unanswered.
    const ask = async <T extends Readonly<Record<string, Json>>>(type: 'acp.permission' | 'acp.interaction', id: string, event: Readonly<Record<string, Json>>,
      read: (content: Readonly<Record<string, unknown>>) => T, requestSignal: AbortSignal, socket = true): Promise<T | undefined> => {
      const expiry = deadline?.question()
      const aborted = AbortSignal.any([signal, requestSignal, ...(expiry ? [expiry] : []), ...(socket ? [connection!.signal] : [])])
      let listener: (() => void) | undefined
      try {
        aborted.throwIfAborted()
        await emit({type, request: id, ...event})
        for (;;) {
          aborted.throwIfAborted()
          const message = await Promise.race([receive(), new Promise<never>((_, reject) => {
            listener = () => reject(new Error('ACP question cancelled')); aborted.addEventListener('abort', listener, {once: true})
            if (aborted.aborted) listener()
          })]).finally(() => {if (listener) aborted.removeEventListener('abort', listener)})
          pendingAnswer = undefined
          let selected: T
          try {
            if (!isObject(message.content) || message.content.type !== type || message.content.request !== id) throw new Error('Answer for another question')
            selected = read(message.content)
          } catch {await emit({type: 'acp.input_refused', request: id}); continue}
          aborted.throwIfAborted()
          await emit({type: type + '_selected', request: id, ...selected})
          aborted.throwIfAborted()
          return selected
        }
      } catch {
        if (failed || signal.aborted || socket && connection!.signal.aborted) {cancel(); return undefined}
        await emit({type: type + '_closed', request: id, reason: expiry?.aborted ? 'expired' : 'withdrawn'})
        return undefined
      } finally {deadline?.enter(phase === 'turn' ? 'work' : 'setup')}
    }
    const question = <T>(work: () => Promise<T | undefined>): Promise<T | undefined> => {
      questions++
      return serially(() => failed || cancelling || signal.aborted ? Promise.resolve(undefined) : work()).finally(() => {questions--})
    }
    const interact = async (presentation: InteractionRequest, original: Json, requestSignal: AbortSignal, link?: string, socket = true, counted = false): Promise<InteractionAnswer> => {
      if (failed || cancelling || signal.aborted || !counted && interactions >= 16) throw new Error('ACP interaction is no longer available')
      if (!counted) interactions++
      const number = interactions
      const selected = await question(() => ask('acp.interaction', 'interaction-' + number, {presentation, native: original}, value => {
        if (!hasKeys(value, ['type', 'request', 'answer'])) throw new Error('Invalid interaction answer')
        return {answer: readInteractionAnswer(presentation, value.answer)}
      }, requestSignal, socket))
      if (link !== undefined && selected?.answer.action !== 'accept') links.delete(link)
      return selected?.answer ?? {action: 'cancel'}
    }
    signal.addEventListener('abort', cancel, {once: true})
    try {
      signal.throwIfAborted()
      const origin = await this.#origin?.(call.id)
      const selectedNative = request?.operation === 'open' ? await readNativeSession(request.native, call.memory, this.component, this.#scope) : undefined
      if (selectedNative) {
        const existing = await this.#findNative(selectedNative, signal)
        if (existing.session) throw new Error('Native session already has a Berry thread; resolve and open that original thread')
      }
      operation = 'claim native session'
      let observed = await this.#state.get('sessions', session)
      // A cancelled use of this resource may still be confirming its cleanup.
      // Wait for that owner rather than refusing a continuation it will release.
      const finishing = isObject(observed.value) && typeof observed.value.pending === 'string' ? this.#uses.get(observed.value.pending) : undefined
      if (finishing && observed.value && (observed.value as Association).pending !== call.id) {
        await Promise.race([finishing.catch(() => {}), new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), {once: true})})])
        observed = await this.#state.get('sessions', session)
      }
      let association: Association
      let candidate: ACPConnection | undefined, oldProcesses: string[] = [], runtime: ACPRuntime
      if (previous) {
        const value = observed.value
        const originalThread = isObject(value) && typeof value.thread === 'string' ? value.thread : (await this.#origin?.(previous))?.thread
        const sameThread = origin !== undefined && origin.thread === originalThread
        if (origin && !sameThread) throw new Error('Native continuity belongs to its original Berry thread')
        if (!isObject(value) || !hasKeys(value, ['implementation', 'native', 'pending'],[...(connected ? ['processes', 'owner'] : []), 'scope', 'cwd', 'thread', 'imported', 'transcript', 'workspace', 'restorable', 'interrupted'])
          || value.implementation !== implementation && !(sameThread && value.scope === this.#scope)
          || !(typeof value.native === 'string' && value.native || request && value.native === null) || value.pending !== null)
          throw new Error('ACP continuation is unavailable or its prior native operation is unconfirmed')
        if (value.scope !== undefined && value.scope !== this.#scope) throw new Error('Native profile scope changed')
        association = {...value as Association, implementation, pending: call.id, scope: this.#scope, ...(origin ? {thread: origin.thread} : {})}
        candidate = this.#connections.get(session)
        if (candidate && !candidate.reusable(acpReuseAllowance(config))) candidate = undefined
        if (association.native && association.restorable === false && !candidate)
          throw new Error('This native session cannot be restored after its connection closed')
        if (candidate && candidate.tools !== address(request?.tools ?? null)) throw new Error('The captured native tool catalog changed')
        if (Array.isArray(value.processes)) {
          if (!value.processes.every(id => typeof id === 'string')) throw new Error('Invalid native process owner')
          oldProcesses = value.processes as string[]
          association = {...association, processes: oldProcesses, ...(typeof value.owner === 'string' ? {owner:value.owner} : {})}
        }
      } else {
        if (observed.version) throw new Error('ACP original opening already has a retained claim')
        association = {implementation, native: selectedNative?.nativeId ?? null, pending: call.id, scope: this.#scope,
          cwd: selectedNative?.cwd ?? config.cwd, ...(origin ? {thread: origin.thread} : {}),
          ...(request?.operation === 'open' ? {imported: request.native} : {})}
      }
      const cwd = association.cwd ?? config.cwd, reports = new ACPReports(call.id, 128, cwd)
      operation = 'validate directories'
      const project = operating ? await computerWorkspaceAccess(this.#computer)?.workspace(cwd, signal) : undefined
      if (association.workspace && project?.version !== association.workspace) throw new Error('Native project directory changed')
      if (project) association = {...association, workspace: project.version}
      if(connected)association={...association,processes:candidate?.processes ?? association.processes ?? [call.id], ...(candidate ? {owner: candidate.owner} : {})}
      {
        operation = 'validate directories'
        const directory = await (project ?? this.#computer).directory(cwd)
        const home = this.#execution ? await this.#execution.home(config.home, signal) : await realpath(config.home)
        if (directory !== cwd || home !== config.home) throw new Error('ACP directory changed')
        operation = 'verify runtime'
        runtime = await this.#verify(config, signal)
      }
      const inputBytes = request ? acpSessionInputBytes : 1048576
      const processBytes = (association.native || attachments ? 16 : request ? 8 : 1) * 1048576
      // A first turn can be as long as any later one: its native framing gets
      // the same allowance as a restored session's replay and turn.
      const transportLimits = request ? {frameBytes: attachments ? 16 * 1048576 : acpSessionInputBytes,
        outputBytes: acpSessionInputBytes, totalBytes: 96 * 1048576, frames: 100256} : undefined
      const selected = this.#execution ? await this.#execution.launch(config, runtime, cwd, signal, {inputBytes, bytes: processBytes}) : {launch: {command: config.runtime.candidate.path,
        args: config.runtime.candidate.args, cwd, timeout: acpTimeout(config), bytes: processBytes, inputBytes,
        inheritEnvironment: inherited}, environment: [{name: 'HOME', value: config.home}, {name: 'USERPROFILE', value: config.home}]}
      // Read-only preflight cannot poison an otherwise confirmed session.
      // Claim before launch/load; uncertain acceptance still blocks reuse.
      operation = 'claim native session'
      claimAttempted = true
      let held = await this.#state.set('sessions', session, observed.version, association, signal)
      if (association.native) await this.#claimNative(association.native, session, signal)
      // Only the CAS winner owns an idle connection or its cleanup. A losing
      // caller must neither retire the winner's process nor remove its cache.
      retained = candidate ?? this.#connections.get(session)
      if (retained) this.#connections.delete(session)
      if (!candidate) {
        operation = 'retire original native processes'
        await retained?.close(); retained = undefined
        for (const id of oldProcesses) {
          const original = await this.#computer.attach(id)
          await original.stop(); await original.done
          if (original.cleanupFailure) throw new Error('Idle native cleanup is unconfirmed')
        }
        if (connected && oldProcesses.length) {
          association = {...association, processes:[call.id], owner:call.id}
          held = await this.#state.set('sessions', session, held.version, association, signal)
        }
      }
      operation = 'open native process'
      let idle: readonly Json[] = []
      if (retained) {
        transport = retained.transport; metadata = retained.metadata; native = retained.native; mcp = retained.mcp
        idle = retained.begin()
      } else {
        if (this.#connections.size >= 4) {
          const available = [...this.#connections].find(([, connection]) => !connection.active)
          if (!available) throw new Error('Native connection capacity is occupied')
          await available[1].close(); this.#connections.delete(available[0])
        }
        const process = await this.#computer.own(call.id, {...selected.launch,
          ...(connected ? {timeout: acpProcessLifetime} : {})}, selected.environment, this.#lifetime.signal)
        transport = new ACPTransport(process, this.#lifetime.signal, transportLimits, connected)
      }
      const app = retained ?? new ACPConnection(transport, call.id, address(request?.tools ?? null))
      retained = app
      app
        .onNotification('session/update', async ({params}) => {
          const observed=transport
          try {
            if (failed || admissionSignal.aborted) return
            // Some agents advertise commands during session/new, before its reply.
            // Retain them inertly and compare their session once new acknowledges.
            if (opening && !native) {
              if (openingSession && openingSession !== params.sessionId) {stop('session changed during opening'); return}
              openingSession = params.sessionId
            } else if (!native || params.sessionId !== native) {
              stop('notification outside its session')
              await emit({type: 'acp.update_refused', phase, native: immutable(params) as Json})
              return
            }
            deadline?.progress()
            // ACP session updates can outlive the prompt response. Retain those
            // observations in their actual phase; they neither reopen the turn
            // nor authorize callbacks or append to its completed answer.
            const updatePhase = phase
            if (request && params.update.sessionUpdate === 'config_option_update') metadata = {...metadata, configOptions: params.update.configOptions}
            if (request && params.update.sessionUpdate === 'current_mode_update') {
              modeUpdates++
              if (metadata.modes) metadata = {...metadata, modes: {...metadata.modes, currentModeId: params.update.currentModeId}}
            }
            let observation: {native: Json; original?: Json} = {native: immutable(params) as Json}
            if (updatePhase === 'history' && transcript) {
              await appendTranscript(transcript, params.update)
              return
            }
            const update = params.update
            if (updatePhase === 'turn' && update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
              && Buffer.byteLength(answer) < 1048576) answer += update.content.text
            if ((update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk'
              || update.sessionUpdate === 'user_message_chunk') && update.content.type === 'text') {
              const {text, ...content} = update.content
              const key = encode({...observation.native as object, update: {...update, content}} as Json)
              if (streaming && (streaming.key !== key || streaming.phase !== updatePhase)) void release()
              if (streaming) {streaming.text += text; streaming.chunks++}
              else streaming = {native: observation.native, key, phase: updatePhase, text, chunks: 1}
              if (streaming.text.length >= 16384) await release()
              else holding ??= setTimeout(() => {void release().catch(() => {})}, 1000)
              return
            }
            if (attachments) {
              try {observation = await retainObservation(observation.native, this.#retain!, signal)}
              catch {stop('native observation retention failed'); throw new Error('ACP observation could not be retained')}
            }
            const presentation = reports.update(params.update)
            let content = params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type !== 'text' ? acpMessageContent(params.update) : undefined
            if (content && typeof content !== 'string' && this.#retain) {
              const part = content.parts[0]!
              if (!('raw' in part)) throw new Error('Native media bytes are unavailable')
              const bytes = Buffer.from(part.raw, 'base64'), filename = part.filename!
              const {file} = await retainFile(this.#retain, (async function* () {yield bytes})(), {mediaType: part.mediaType, filename}, signal)
              content = {parts: [{mediaType: part.mediaType, filename, bytes: bytes.length, file}]}
            }
            void release()
            await observe({type: 'acp.update', phase: updatePhase, ...observation, ...(presentation ? {presentation} : {}),
              ...(content !== undefined ? {content} : {})})
            if (params.update.sessionUpdate === 'available_commands_update') app.commands = immutable(params) as Json
          } finally {observed?.notificationHandled()}
        })
        .onRequest('session/request_permission', async ({params, signal: requestSignal}) => {
          if (failed || cancelling || signal.aborted || phase !== 'turn' || params.sessionId !== native) {stop('permission outside its session or turn'); return cancelled}
          deadline?.progress()
          const options = params.options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once')
          const decline = options.find(option => option.kind === 'reject_once')
          // An unanswered, excess or unpresentable request is declined alone;
          // the agent continues its turn without that operation.
          const declined: RequestPermissionResponse = decline ? {outcome: {outcome: 'selected', optionId: decline.optionId}} : cancelled
          let presentation
          try {
            if (++permissionNumber > 64 || !options.length || new Set(options.map(option => option.optionId)).size !== options.length) throw new Error('Unsupported permission choices')
            presentation = permissionRequest(params, options, agentTitle, cwd, reports.reported(params.toolCall.toolCallId))
          } catch {await emit({type: 'acp.permission_refused', native: immutable(params) as Json}); return declined}
          const id = 'permission-' + permissionNumber
          const selected = await question(() => ask('acp.permission', id, {native: immutable(params) as Json, options: immutable(options) as Json, presentation}, value => {
            if (!hasKeys(value, ['type', 'request', 'option']) || !options.some(option => option.optionId === value.option)) throw new Error('Unknown permission option')
            return {option: value.option as string}
          }, requestSignal))
          return selected ? {outcome: {outcome: 'selected', optionId: selected.option}} : cancelling || signal.aborted || requestSignal.aborted ? cancelled : declined
        })
      if (interactive) app.onRequest('elicitation/create', async ({params,signal: requestSignal}) => {
        const scoped = 'sessionId' in params ? phase==='turn' && params.sessionId===native
          : authenticate && phase==='setup' && ['authenticate','session/new'].includes(transport!.pendingRequest(params.requestId) ?? '')
        if (failed || cancelling || signal.aborted || !scoped || ++interactions>16)
          throw RequestError.invalidParams('Elicitation requires the active native session and an available interaction slot')
        let presentation
        try {presentation=elicitationRequest(params,agentTitle)} catch {throw RequestError.invalidParams('This elicitation cannot be represented by the supported form or HTTPS controls')}
        if (params.mode==='url') {
          if (typeof params.elicitationId!=='string' || !params.elicitationId || params.elicitationId.length>512 || links.has(params.elicitationId)) throw RequestError.invalidParams('Invalid or duplicate elicitation ID')
          links.add(params.elicitationId)
        }
        const answer=await interact(presentation,immutable(params) as Json,requestSignal,params.mode==='url' && typeof params.elicitationId==='string' ? params.elicitationId : undefined,true,true)
        return {action:answer.action,...(answer.action==='accept' && answer.values ? {content:immutable(answer.values) as Record<string,string|number|boolean|string[]>} : {})}
      }).onNotification('elicitation/complete',async({params})=>{
        if (links.delete(params.elicitationId)) await emit({type:'acp.interaction_completed',native:immutable(params) as Json})
      })
      const textAccess=operating ? project ?? computerTextAccess(this.#computer) : undefined
      if(textAccess) {
        files=new ACPFiles(textAccess,this.#computer.platform,id=>!failed && !cancelling && !signal.aborted && phase==='turn' && id===native,
          emit,()=>stop('workspace operation unconfirmed'),transport!.outputBytes)
        app.onRequest('fs/read_text_file',({params,requestId,signal:requestSignal})=>files!.read(params,requestId,AbortSignal.any([signal,requestSignal])))
          .onRequest('fs/write_text_file',({params,requestId,signal:requestSignal})=>files!.write(params,requestId,AbortSignal.any([signal,requestSignal])))
      }
      const terminalAccess=operating && this.#clock && this.#computer.interfaces.some(item=>item.name==='berry.process.ordered-output' && item.version===1)
      if(terminalAccess) {
        let admission=Promise.resolve()
        terminals=new ACPTerminals({platform:this.#computer.platform,directory:path=>(project ?? this.#computer).directory(path),own:async(id,launch,environment,signal)=>{
          const recorded=admission.then(async()=>{
            signal.throwIfAborted()
            if(failed || cancelling || phase!=='turn')throw new Error('Terminal owner admission is no longer available')
            association={...association,processes:[...association.processes!,id]}
            held=await this.#state.set('sessions',session,held.version,association,signal)
          })
          admission=recorded;await recorded
          return this.#computer.own(id,launch,environment,signal)
        }},selected,this.#clock!,call.id,id=>!failed && !cancelling && !signal.aborted && phase==='turn' && id===native,
          emit,()=>stop('terminal operation unconfirmed'))
        app.onRequest('terminal/create',({params,requestId,signal:requestSignal})=>terminals!.create(params,requestId,AbortSignal.any([signal,requestSignal])))
          .onRequest('terminal/output',({params,signal:requestSignal})=>terminals!.output(params.sessionId,params.terminalId,AbortSignal.any([signal,requestSignal])))
          .onRequest('terminal/wait_for_exit',({params,signal:requestSignal})=>terminals!.wait(params.sessionId,params.terminalId,AbortSignal.any([signal,requestSignal])))
          .onRequest('terminal/kill',({params,signal:requestSignal})=>terminals!.kill(params.sessionId,params.terminalId,AbortSignal.any([signal,requestSignal])))
          .onRequest('terminal/release',({params,signal:requestSignal})=>terminals!.release(params.sessionId,params.terminalId,AbortSignal.any([signal,requestSignal])))
      }
      // Native command advertisements belong to this connection, like session
      // settings. A new admitted use projects the last observed list without
      // asking the native agent to repeat it or replaying earlier answer text.
      if (app.commands) await emit({type:'acp.update', phase:'idle', native:app.commands})
      app.activate()
      connection = app.connect()
      for (const observation of idle) {
        const update = (observation as {native?: {update?: import('@agentclientprotocol/sdk').SessionUpdate}}).native?.update
        if (update?.sessionUpdate === 'config_option_update') metadata = {...metadata, configOptions: update.configOptions}
        if (update?.sessionUpdate === 'current_mode_update' && metadata.modes)
          metadata = {...metadata, modes: {...metadata.modes, currentModeId: update.currentModeId}}
        await emit({type:'acp.update', phase:'idle', native:(observation as {native:Json}).native})
        if (update?.sessionUpdate === 'available_commands_update') app.commands = (observation as {native:Json}).native
      }
      if (signal.aborted) {stop('opening cancelled'); signal.throwIfAborted()}
      operation = 'initialize protocol'
      const initialize=()=>connection!.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION,
        clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: request ? {session: {configOptions: {boolean: {}}},...(interactive ? {elicitation:{form:{},url:{}}} : {}),
          ...(authenticate && this.#clock ? {auth:{terminal:true}} : {}),...(textAccess ? {fs:{readTextFile:true,writeTextFile:true}} : {}),...(terminalAccess ? {terminal:true} : {})} : {}})
      let initialized = app.initialized ?? await initialize()
      await emit(app.initialized ? {type:'acp.reused',session} : {type:'acp.initialized',native:immutable(connected ? authenticationObservation(initialized) : initialized) as Json})
      if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error('ACP requires protocol v1')
      association = {...association, restorable: !!(initialized.agentCapabilities?.loadSession || initialized.agentCapabilities?.sessionCapabilities?.resume)}
      let mcpServers:import('@agentclientprotocol/sdk').McpServer[]=[]
      let mcpGeneration=0
      const openMCP=async()=>{if(request?.tools?.length){
        if (mcp) {
          mcp.bind(()=>!failed && !cancelling && !signal.aborted && phase==='turn',emit,()=>stop('scoped MCP transport unconfirmed'))
          return
        }
        if(++mcpGeneration>2)throw new Error('Scoped MCP setup allowance exceeded')
        operation='resolve scoped MCP helper'
        const local=fileURLToPath(new URL('../../adapters/mcp/delegation-worker.ts',import.meta.url)),remote=hostComputerAccess(this.#computer)
        const worker=remote ? await remote.hostFile(local,signal) : local
        if(typeof this.#computer.runtime!=='string')throw new Error('This Computer does not supply a native helper runtime')
        // The helper is Berry's own code: on this host it resolves modules as
        // this process does; a remote host runs its own copy without them.
        const helper=[...(remote ? [] : modulePreloads(globalThis.process.execArgv)),worker]
        const owner=call.id+':mcp:'+mcpGeneration
        operation='claim scoped MCP process'
        association={...association,processes:[...association.processes!,owner]}
        held=await this.#state.set('sessions',session,held.version,association,signal)
        operation='launch scoped MCP process'
        const process=await this.#computer.own(owner,{...selected.launch,command:this.#computer.runtime,args:helper,inputBytes:262144,bytes:1048576,
          timeout:acpProcessLifetime},selected.environment,this.#lifetime.signal)
        mcp=new ACPToolBridge(process,request.tools,()=>!failed && !cancelling && !signal.aborted && phase==='turn',emit,()=>stop('scoped MCP transport unconfirmed'))
        operation='await scoped MCP readiness'
        const ready=await mcp.ready
        mcpServers=initialized.agentCapabilities?.mcpCapabilities?.http ? [{type:'http',name:'berry',url:ready.url,headers:[{name:'Authorization',value:'Bearer '+ready.token}]}]
          : [{name:'berry',command:this.#computer.runtime,args:[...helper,'--stdio-client'],env:[{name:'BERRY_SCOPED_MCP_URL',value:ready.url},{name:'BERRY_SCOPED_MCP_TOKEN',value:ready.token}]}]
      }}
      await openMCP()
      if (app.native) {
        native = app.native
        if (association.native !== native) {
          association = {...association, native}
          held = await this.#state.set('sessions', session, held.version, association, signal)
        }
      } else if (association.native) {
        if (!association.restorable) throw new Error('This native agent does not support restoring the selected session')
        app.prompted = true
        operation = 'restore native session'
        native = association.native; phase = 'history'
        const load = initialized.agentCapabilities?.loadSession && (selectedNative !== undefined || !initialized.agentCapabilities?.sessionCapabilities?.resume)
        if (request && this.#retain && (load || !association.transcript)) transcript = new TranscriptWriter(this.#retain,
          association.imported ?? {source: this.component, scope: this.#scope, nativeId: native, cwd}, call.id, cwd)
        sessionDispatched = true
        const restored = load
          ? await connection.agent.request('session/load', {sessionId: native, cwd, mcpServers})
          : await connection.agent.request('session/resume', {sessionId: native, cwd, mcpServers})
        if (transcript) {
          transcriptReference = await transcript.finish(load ? 'complete' : 'unavailable', load ? undefined : 'This connection resumed native context without replaying prior messages.')
          transcript = undefined
          await emit({type: 'acp.history', transcript: transcriptReference})
          // Import the opening snapshot once. Later native loads also contain
          // Berry's own turns; replaying them into the feed duplicates answers.
          if (association.imported && !association.transcript) {
            await emit({type: 'conversation.history', transcript: transcriptReference})
          }
          association = {...association, transcript: association.transcript ?? transcriptReference}
        }
        if (association.imported && previous && association.transcript) await emit({type: 'activity.report',
          id: session + ':native-history', title: 'Native history snapshot', status: 'unknown',
          text: load ? 'Earlier messages are shown from the original imported snapshot. The new native replay is retained in Activity; later work outside Berry may not be represented in the feed.'
            : 'Native context resumed without replaying messages. Earlier messages are shown from the original imported snapshot; later work outside Berry may not be represented in the feed.'})
        if (request) {
          retainMetadata(restored)
          await emit({type: 'acp.restored', native: immutable(restored) as Json})
        }
      } else {
        operation = 'create native session'
        opening = true
        let opened
        sessionDispatched = true
        try {opened = await connection.agent.request('session/new', {cwd, mcpServers})}
        catch (error) {
          if (!authenticate || !(error instanceof RequestError) || error.code!==RequestError.authRequired().code) throw error
          // The explicit setup refusal precedes any native session or prompt.
          // Login is a separate user choice, not an inference retry policy.
          opening=false
          const methods=(initialized.authMethods ?? []).filter(method=>!('type' in method) || method.type==null || method.type==='terminal' && this.#clock)
          if (!methods.length || methods.length>16 || new Set(methods.map(method=>method.id)).size!==methods.length) throw error
          const presentation=readInteractionRequest({kind:'form',title:'Sign in to '+agentTitle,
            message:'Choose how to sign in to this agent. Your Berry account is separate.',fields:[{id:'method',type:'string',label:'Sign-in method',required:true,
              choices:methods.map(method=>({value:method.id,label:method.name,...(method.description ? {description:method.description} : {})}))}]})
          const choice=await interact(presentation,{type:'authentication',methods:methods.map(method=>({id:method.id,name:method.name}))},signal)
          const refuseAuthentication=async(message:string):Promise<ToolResult>=>{
            await this.#terminals.get(call.id)?.close();this.#terminals.delete(call.id)
            if(login){await login.stop();await login.done;if(login.cleanupFailure)throw new Error('Native login cleanup is unconfirmed')}
            await release()
            phase='finished';connection!.close();await mcp?.close();await transport!.close()
            if(failed || signal.aborted)throw new Error('ACP sign-in did not finish cleanly')
            await this.#state.set('sessions',session,held.version,{...association,pending:null,processes:[]})
            const settings=acpSessionSettings(session,{},initialized.agentCapabilities ?? {},embeddedBlob,attachments)
            return {isError:false,content:{session,text:'',result:null,status:'refused',message,settings,configuration:[]}}
          }
          if(choice.action!=='accept')return await refuseAuthentication('Sign-in was cancelled. Send a message when you are ready to sign in.')
          operation='authenticate native account'
          const method=methods.find(method=>method.id===choice.values!.method)!
          if('type' in method && method.type==='terminal') {
            const selectedLogin=terminalAuthentication(selected,method,this.#computer.platform)
            connection.close();await transport.close()
            association={...association,processes:[...association.processes!,call.id+':login']}
            held=await this.#state.set('sessions',session,held.version,association,signal)
            operation='launch native sign-in terminal'
            login=await this.#computer.own(call.id+':login',selectedLogin.launch,selectedLogin.environment,signal)
            await login.ready
            const control=terminalControl(login,this.#clock!)
            this.#terminals.set(call.id,control)
            // The former ACP connection is closed. This direct human terminal
            // interaction belongs to the call lifetime, not that socket signal.
            const answer=await interact(readInteractionRequest({kind:'terminal',title:'Sign in to '+agentTitle,
              message:'Complete sign-in in the native terminal, then continue. Closing this request never signs out your existing account.',
              channel:this.terminalChannel.name,use:call.id},true),{type:'terminal_authentication',method:method.id},signal,undefined,false)
            await control.close();this.#terminals.delete(call.id)
            operation='confirm native sign-in terminal exit'
            const observed=await login.read()
            if(observed.state==='exited'){await login.stop();await login.done}
            if(answer.action!=='accept' || !login.finished || login.cleanupFailure || observed.exitCode!==0 || observed.timedOut || observed.truncated || observed.reason)
              return await refuseAuthentication('Sign-in did not finish successfully. Your message was not sent. Send it again when you are ready to sign in.')
            association={...association,processes:[...association.processes!,call.id+':authenticated']}
            held=await this.#state.set('sessions',session,held.version,association,signal)
            // The relaunch reuses the reviewed launch; its runtime must not change meanwhile.
            if(address(await this.#verify(config,signal))!==address(runtime))throw new Error('The native runtime changed during sign-in; send your message again')
            operation='reinitialize after native sign-in'
            const authenticated=await this.#computer.own(call.id+':authenticated',selected.launch,selected.environment,signal)
            transport=new ACPTransport(authenticated,this.#lifetime.signal,transportLimits,true)
            connection=app.connect(transport)
            initialized=await initialize()
            if(initialized.protocolVersion!==PROTOCOL_VERSION)throw new Error('Protocol changed after native authentication')
            association = {...association, restorable: !!(initialized.agentCapabilities?.loadSession || initialized.agentCapabilities?.sessionCapabilities?.resume)}
            await emit({type:'acp.reinitialized',native:immutable(authenticationObservation(initialized)) as Json})
          } else await connection.agent.request('authenticate',{methodId:method.id})
          await emit({type:'acp.authenticated'})
          signal.throwIfAborted()
          if (failed || questions) throw new Error('ACP authentication callbacks did not complete')
          await openMCP()
          opening=true; operation='create authenticated native session'
          opened=await connection.agent.request('session/new',{cwd,mcpServers})
        }
        if (!opened.sessionId || opened.sessionId.length > 4096 || (openingSession && openingSession !== opened.sessionId)) throw new Error('ACP native session ID is invalid')
        native = opened.sessionId
        if (request) {
          retainMetadata(opened)
          await emit({type: 'acp.opened', native: immutable(opened) as Json})
        }
        opening = false
        association = {...association, native}
        held = await this.#state.set('sessions', session, held.version, association, signal)
      }
      await release()
      if (!request || request.operation === 'prompt' || association.imported || app.prompted) await this.#claimNative(native!, session, signal)
      await emit({type: 'acp.session', session})
      signal.throwIfAborted()
      if (failed || questions || cancelling) throw new Error('ACP setup failed or has unresolved callbacks')
      let refusal: string | undefined
      let result: Json = null
      const capabilities = initialized.agentCapabilities ?? {}
      const configure = async (id: string, value: string | boolean) => {
        sessionDispatched = true
        operation = 'configure native session'
        if (metadata.configOptions != null) {
          const changed = await connection!.agent.request('session/set_config_option', {sessionId: native!, configId: id,
            ...(typeof value === 'boolean' ? {type: 'boolean', value} : {value})})
          metadata = {...metadata, configOptions: changed.configOptions}
          result = immutable(changed) as Json
        } else {
          const before = modeUpdates
          result = immutable(await connection!.agent.request('session/set_mode', {sessionId: native!, modeId: value as string})) as Json
          if (modeUpdates === before) metadata = {...metadata, modes: {...metadata.modes!, currentModeId: value as string}}
        }
        await emit({type: 'acp.configured', native: result})
        signal.throwIfAborted()
        if (failed) throw new Error('ACP configuration callbacks failed')
      }
      let prompt, prepared: Awaited<ReturnType<typeof prepareAttachments>> | undefined
      if (!request || request.operation === 'prompt') {
        try {
          if (attachments && request?.operation === 'prompt') prepared = await prepareAttachments(promptContent(request), capabilities, call.memory, signal)
          else prompt = request?.operation === 'prompt' ? acpSessionPrompt(promptContent(request), capabilities, embeddedBlob) : [{type: 'text' as const, text}]
        }
        catch (error) {refusal = error instanceof Error ? error.message : 'This input is unsupported. Nothing was sent.'}
      }
      if (request?.operation === 'configure' && request.configuration && request.revision !== address({session, configuration: request.configuration,
        attachments: acpSessionSettings(session, metadata, capabilities, embeddedBlob, attachments).attachments}))
        refusal = 'Session settings changed. Review the current choices and try again. The requested change was not applied.'
      if (!refusal && request && 'configuration' in request && request.configuration) {
        for (const desired of request.configuration) {
          const declared = acpSessionConfiguration(metadata).find(item => item.id === desired.id)
          const option = acpSessionSettings(session, metadata, capabilities, embeddedBlob, attachments).options.find(item => item.id === desired.id)
          if (!declared || declared.declaration !== desired.declaration || !option
            || (option.type === 'boolean' ? typeof desired.value !== 'boolean'
              : desired.value !== option.value && !option.choices.some(choice => choice.value === desired.value))) {
            refusal = 'Session options changed. Review the current settings before sending again. No prompt was sent.'; break
          }
          if (declared.value !== desired.value) await configure(desired.id, desired.value)
        }
        const observed = acpSessionConfiguration(metadata)
        if (!refusal && request.configuration.some(desired => !observed.some(item => item.id === desired.id && item.value === desired.value && item.declaration === desired.declaration)))
          refusal = 'The agent did not confirm all requested settings. Review the current settings. No prompt was sent.'
      }
      if (!refusal && prepared) {
        operation = 'publish attachments'
        try {
          if (!this.#files) throw new Error('Attachment workspace is unavailable')
          prompt = await publishAttachments(prepared, this.#files, this.component + ':' + call.id,
            {platform: this.#computer.platform, file: this.#execution?.file ?? (async path => realpath(path)),
              ...(project && project.root !== config.cwd ? {importFile: project.importFile} : {})}, signal, emit)
        } catch {
          signal.throwIfAborted()
          // Publication may have retained some files, but no prompt was sent.
          // Do not poison an otherwise confirmed native conversation or replay
          // an uncertain write. Keep already admitted attachment observations.
          refusal = 'Could not make the attachments available to this agent. Your message was not sent.'
        }
      }
      // ACP sets no size on a prompt; it travels in one frame of this connection.
      // A prompt that frame cannot carry is refused before it is sent.
      if (!refusal && prompt && Buffer.byteLength(JSON.stringify({jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER, method: 'session/prompt',
        params: {sessionId: native, prompt}})) + 1 > transport!.outputBytes)
        refusal = 'This message is too large for one message to this agent. Attach long text or large content as a file. Nothing was sent.'
      if (!refusal && prompt) {
        phase = 'turn'
        deadline?.enter('work')
        signal.throwIfAborted()
        operation = 'native prompt'
        prompted = true
        app.prompted = true
        sessionDispatched = true
        result = immutable(await connection.agent.request('session/prompt', {sessionId: native, prompt})) as Json
      } else if (!refusal && request?.operation === 'configure') {
        const settings = acpSessionSettings(session, metadata, capabilities, embeddedBlob, attachments), option = settings.options.find(option => option.id === request.id)
        if (request.revision !== settings.revision) refusal = 'Session settings changed. Review the current choices and try again. The requested change was not applied.'
        else if (!option || (option.type === 'boolean' ? typeof request.value !== 'boolean' : !option.choices.some(choice => choice.value === request.value)))
          refusal = 'This setting or value is no longer offered. The requested change was not applied.'
        else await configure(request.id, request.value)
      }
      await release()
      if (failed || questions || files?.pending || terminals?.pending || mcp?.pending) throw new Error('ACP final response arrived before the original callbacks completed')
      phase = 'finished'
      if (cancelling) {
        // The peer acknowledged its terminal response within the cooperative
        // grace. Slow local cleanup cannot retroactively make that response
        // unconfirmed; final admission retains a finite cleanup allowance.
        clearTimeout(cancellationTimer)
        cancellationTimer = setTimeout(() => admissionEnd.abort(), 5000)
      }
      operation = 'retain native result'
      await emit({type: 'acp.result', native: result})
      operation = 'close native process'
      await terminals?.close();await files?.close()
      if (connected) association = {...association, processes: association.processes!.filter(id => !id.includes(':terminal:'))}
      keep = connected && !signal.aborted && !connection.signal.aborted && !mcp?.used
      if (!keep) {await mcp?.close();await transport.drain();connection.close()}
      await release()
      if (failed) throw new Error('ACP final observations were not accepted')
      const settings = request ? acpSessionSettings(session, metadata, capabilities, embeddedBlob, attachments) : undefined
      if (settings) await emit({type: 'acp.settings', settings})
      // Native terminal response, output admission and cleanup are all observed
      // before releasing continuity. Failure of any one keeps the claim pending.
      // ACP new does not guarantee a resumable transcript before the first
      // prompt. Metadata-only openings are disposable after confirmed cleanup;
      // their exact native observations remain in History. Once prompted, the
      // association is never substituted, even if a later native load fails.
      if (keep) {
        if (this.#connections.size >= 4) {
          const [old, connection] = this.#connections.entries().next().value!
          await connection.close(); this.#connections.delete(old)
        }
        signal.throwIfAborted()
        // Detach this completed use before publishing the idle connection. A
        // later claimant may start as soon as State accepts the release, even
        // if this caller loses its acknowledgment or closes its original Port.
        signal.removeEventListener('abort', cancel); clearTimeout(cancellationTimer); deadline?.close()
        app.initialized = initialized; app.metadata = metadata; app.native = native
        if (mcp) app.mcp = mcp
        app.processes = association.processes ?? [call.id]
        app.idle(); this.#connections.set(session, app); retainedIdle = true
      }
      operation = 'release native session claim'
      await this.#state.set('sessions', session, held.version, {...association, ...(request && !app.prompted && !prompted ? {native: null} : {}), pending: null,
        ...(connected ? {processes: keep ? association.processes! : [], ...(keep ? {owner: app.owner} : {})} : {})})
      return {isError: false, content: {session, text: answer, result,
        ...(request ? {status: refusal ? 'refused' : 'completed', ...(refusal ? {message: refusal} : {}), settings: settings!, configuration: acpSessionConfiguration(metadata)} : {})}}
    } catch (error) {
      // Text received before the failure is part of the original record.
      await release().catch(() => {})
      if (transcript) {
        try {
          transcriptReference = await transcript.finish('partial', 'Native history replay did not complete.')
          await emit({type: request?.operation === 'open' ? 'conversation.history' : 'acp.history', transcript: transcriptReference})
        } catch { /* The original failure remains unconfirmed; never invent a complete import. */ }
      }
      // A lost release receipt cannot close a connection already acquired by
      // another winner. If release never committed, State still fences this
      // idle owner; its bounded idle lifetime cleans it without admitting work.
      keep = retainedIdle
      const originalCode = error instanceof Error && 'code' in error ? error.code : undefined
      const code = Number.isSafeInteger(originalCode) ? originalCode as number
        : typeof originalCode === 'string' && ['ENOENT','EACCES','EPERM','EIO','EPIPE','ECONNRESET','ETIMEDOUT','ABORT_ERR','ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(originalCode)
          ? originalCode : undefined
      if (!signal.aborted && (!claimAttempted || !sessionDispatched || ['validate directories', 'verify runtime'].includes(operation))) {
        if (claimAttempted && !sessionDispatched) {
          // Initialization and local setup are not native session operations.
          // Release only our own claim, after its original processes terminate.
          await Promise.all([retained?.close() ?? transport?.close(), mcp?.close()])
          await release()
          const original = await this.#state.get('sessions', session)
          if (isObject(original.value) && original.value.pending === call.id) await this.#state.set('sessions', session,
            original.version, {...original.value, pending: null, ...(connected ? {processes: []} : {})})
        }
        return {isError: true, content: {error: {type: previous && operation === 'claim native session' ? 'acp_continuation_refused' : 'acp_setup_refused',
          phase: operation, ...(code === undefined ? {} : {code}),
          message: 'The selected native session, owning thread or host connection is unavailable or incompatible. Continue through its original Berry thread or review the connection in Agents. No session operation or prompt was sent.'}}}
      }
      // Preserve the boundary and protocol/OS code, never external messages,
      // paths, bodies or credentials. Diagnosis does not release continuity.
      const reason = code === RequestError.authRequired().code ? 'native sign-in required'
        : failureReason || (deadline?.signal.aborted ? String(deadline.signal.reason.message) : signal.aborted ? 'use cancelled or expired' : 'operation failed')
      const cause = Object.assign(new Error(`ACP ${operation}: ${reason}; external message withheld`), code === undefined ? {} : {code})
      interrupted = claimAttempted
      throw failure = new Error('ACP turn was interrupted before a confirmed result. Original events remain in this call. Once its processes stop, the native session continues on its next use; no prompt was retried.', {cause})
    } finally {
      incomingEnd.abort();await incoming
      if (!keep) {
        if (retained && this.#connections.get(session) === retained) this.#connections.delete(session)
        connection?.close()
      }
      try {
        const cleanup=await Promise.allSettled([!keep ? retained?.close() ?? transport?.close() : undefined,
          !keep ? mcp?.close() : undefined,terminals?.close(),files?.close(),(async()=>{
          await this.#terminals.get(call.id)?.close();this.#terminals.delete(call.id)
          if(login){await login.stop();await login.done;if(login.cleanupFailure)throw new Error('Native authentication cleanup is unconfirmed')}
        })()])
        if(cleanup.some(result=>result.status==='rejected'))throw new Error('ACP owner cleanup is unconfirmed')
        if (interrupted && !keep) await this.#interrupted(session, call.id).catch(() => {})
      }
      catch {this.#cleanupFailed = true; throw new Error('ACP process cleanup is unconfirmed; native continuity remains pending', failure ? {cause: failure} : undefined)}
      finally {
        clearTimeout(holding)
        await tail.catch(() => {})
        admissionEnd.abort();deadline?.close()
        signal.removeEventListener('abort', cancel);clearTimeout(cancellationTimer)
      }
    }
  }
}
