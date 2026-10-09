import {realpath} from 'node:fs/promises'
import {client, PROTOCOL_VERSION, RequestError, type ClientConnection, type RequestPermissionResponse} from '@agentclientprotocol/sdk'
import {Resource} from '../../machine/resource.ts'
import {address, encode, immutable, type Json} from '../../machine/memory/value.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import type {Port} from '../../machine/ports/port.ts'
import type {ComponentState} from '../contracts.ts'
import type {ProcessResource, Launch} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {CommandComputer} from '../computer/contract.ts'
import {isObject, hasKeys} from '../../utils/object.ts'
import {verifyACPRuntime, type ACPConfiguration} from './configuration.ts'
import {ACPTransport} from './transport.ts'

const inherited = ['PATH', 'LANG', 'LC_ALL', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT']
const cancelled: RequestPermissionResponse = {outcome: {outcome: 'cancelled'}}
type Association = {implementation: string; native: string | null; pending: string | null}
type ACPComputer = ProcessResource & CommandComputer & {directory(path: string): Promise<string>; readonly sandboxed: false}

// A concrete runtime profile pins its bridge and resolves paths in its original
// host scope. It supplies no execution owner, session store or retry policy.
export type ACPExecution = Readonly<{
  identity: string
  home(path: string, signal: AbortSignal): Promise<string>
  verify(configuration: ACPConfiguration, signal: AbortSignal): Promise<void>
  launch(configuration: ACPConfiguration, cwd: string, signal: AbortSignal): Promise<Readonly<{launch: Launch; environment: Environment}>>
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
  readonly id = 'acp'
  readonly component: string
  readonly version: string
  readonly interfaces = Object.freeze([Object.freeze({name: 'berry.acp.text', version: 1})])
  readonly #computer: ACPComputer
  readonly #configuration: ACPConfiguration
  readonly #workspace: string
  readonly #state: ComponentState
  readonly #execution: ACPExecution | undefined
  readonly #lifetime = new AbortController()
  readonly #uses = new Map<string, Promise<ToolResult>>()
  #cleanupFailed = false
  constructor(component: string, computer: ProcessResource, configuration: ACPConfiguration, workspace: string, state: ComponentState, execution?: ACPExecution) {
    super(address({component, computer: computer.identity, configuration, ...(execution ? {execution: execution.identity} : {})}))
    if (!acceptsComputer(computer) || computer.platform !== configuration.runtime.candidate.platform)
      throw new Error('ACP requires a durable local Computer in the reviewed host scope; this profile does not translate sandbox paths')
    this.component = component
    this.#computer = computer; this.#configuration = immutable(configuration); this.#workspace = workspace; this.#state = state; this.#execution = execution
    this.version = address({implementation: 'acp-text-v1-sdk-1.7.0', resource: this.identity, computer: computer.version})
  }
  get binding(): Binding {
    const name = this.component + '.prompt'
    return {id: name, version: this.version,
      port: {input: true, output: true, limits: {messages: 1024, bytes: 3 * 1048576, pending: 32}},
      tool: {definition: {name, description: 'Send one text turn to the explicitly configured native ACP harness. Omit session only for a new native session. Continue using the Berry session returned by this Tool, never an arbitrary native ID. Read original events and answer acp.permission through this call Port. Loss leaves effects unknown and blocks that session; no prompt is retried. The harness uses its own profile and host-account access, not an OS sandbox.',
        input: {type: 'object', properties: {text: {type: 'string'}, session: {type: 'string'}}, required: ['text'], additionalProperties: false}},
      execute: (args, call) => this.#execute(args, call),
      recover: async (_args, call) => {
        // A surviving owner may be stopped, never asked to repeat its prompt.
        const process = await this.#computer.attach(call.id)
        await process.stop(); await process.done
        if (process.cleanupFailure) throw new Error('ACP recovery cleanup is unconfirmed')
        return undefined
      }}}
  }
  async close(): Promise<void> {
    this.#lifetime.abort()
    await Promise.allSettled(this.#uses.values())
    if (this.#cleanupFailed) throw new Error('ACP process cleanup is unconfirmed')
  }
  #execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    if (!isObject(args) || !hasKeys(args, ['text'], ['session']) || typeof args.text !== 'string' || !args.text.trim()
      || Buffer.byteLength(args.text) > 65536 || (args.session !== undefined && (typeof args.session !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,256}$/.test(args.session))))
      return Promise.reject(new Error('ACP requires nonempty text up to 64 KiB and an optional exact Berry session ID'))
    this.#lifetime.signal.throwIfAborted()
    if (!call.port || this.#uses.size >= 4 || this.#uses.has(call.id)) return Promise.reject(new Error('ACP requires a duplex call Port and an available turn slot'))
    const work = this.#turn(args.text, args.session as string | undefined, call, call.port)
    this.#uses.set(call.id, work)
    void work.finally(() => this.#uses.delete(call.id)).catch(() => {})
    return work
  }
  async #turn(text: string, previous: string | undefined, call: Parameters<Tool['execute']>[1], port: Port): Promise<ToolResult> {
    const config = this.#configuration, session = previous ?? call.id
    const signal = AbortSignal.any([call.signal, this.#lifetime.signal, AbortSignal.timeout(config.seconds * 1000)])
    let connection: ClientConnection | undefined, transport: ACPTransport | undefined, native: string | undefined
    let phase: 'setup' | 'history' | 'turn' | 'finished' = 'setup'
    let opening = false, openingSession: string | undefined
    let tail = Promise.resolve(), queued = 0, count = 0, bytes = 0, answer = '', permission = false, permissionNumber = 0
    let failed = false, cancelling = false, cancellationTimer: ReturnType<typeof setTimeout> | undefined
    let operation = 'validate directories', failureReason = ''
    const stop = (reason: string) => {failed = true; failureReason ||= reason; connection?.close(new Error('ACP connection refused or incomplete'))}
    const emit = (content: Json): Promise<void> => {
      bytes += Buffer.byteLength(encode(content))
      if (++count > 512 || ++queued > 32 || bytes > 2 * 1048576) {stop('event allowance exceeded'); return Promise.reject(new Error('ACP event allowance exceeded'))}
      const id = 'acp-' + count
      const pending = tail.then(async () => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([port.emit({id, kind: 'message', content}), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('ACP event admission timed out')), 2000)
          })])
        } finally {clearTimeout(timer); queued--}
      })
      tail = pending
      void pending.catch(() => stop('event admission failed'))
      return pending
    }
    const cancel = () => {
      if (cancelling) return
      cancelling = true
      if (native && phase === 'turn') void connection?.agent.notify('session/cancel', {sessionId: native}).catch(() => stop('cancellation notification failed'))
      // ACP cancellation is cooperative. Finite grace is not remote completion.
      cancellationTimer ??= setTimeout(() => stop('cancellation grace expired'), 500)
    }
    signal.addEventListener('abort', cancel, {once: true})
    try {
      signal.throwIfAborted()
      const cwd = await this.#computer.directory(config.cwd)
      const home = this.#execution ? await this.#execution.home(config.home, signal) : await realpath(config.home)
      if (cwd !== config.cwd || home !== config.home) throw new Error('ACP directory changed')
      operation = 'claim native session'
      const observed = await this.#state.get('sessions', session)
      let association: Association
      if (previous) {
        const value = observed.value
        if (!isObject(value) || !hasKeys(value, ['implementation', 'native', 'pending']) || value.implementation !== this.version
          || typeof value.native !== 'string' || !value.native || value.pending !== null)
          throw new Error('ACP continuation is unavailable or its prior native operation is unconfirmed')
        association = {implementation: this.version, native: value.native, pending: call.id}
      } else {
        if (observed.version) throw new Error('ACP original opening already has a retained claim')
        association = {implementation: this.version, native: null, pending: call.id}
      }
      // Claim before launch/load. A lost acknowledgement leaves the exact claim
      // unresolved; no different call may enter this native session after restart.
      let held = await this.#state.set('sessions', session, observed.version, association, signal)
      operation = 'verify runtime'
      if (this.#execution) await this.#execution.verify(config, signal)
      else await verifyACPRuntime(config, this.#workspace, signal)
      const selected = this.#execution ? await this.#execution.launch(config, cwd, signal) : {launch: {command: config.runtime.candidate.path,
        args: config.runtime.candidate.args, cwd, timeout: config.seconds * 1000, bytes: 1048576, inputBytes: 1048576,
        inheritEnvironment: inherited}, environment: [{name: 'HOME', value: config.home}, {name: 'USERPROFILE', value: config.home}]}
      operation = 'open native process'
      const process = await this.#computer.own(call.id, selected.launch, selected.environment, signal)
      transport = new ACPTransport(process, this.#lifetime.signal)
      const app = client({name: 'Berry'})
        .onNotification('session/update', async ({params}) => {
          // Some agents advertise commands during session/new, before its reply.
          // Retain them inertly and compare their session once new acknowledges.
          if (opening && !native) {
            if (openingSession && openingSession !== params.sessionId) {stop('session changed during opening'); return}
            openingSession = params.sessionId
          } else if (!native || params.sessionId !== native || phase === 'finished') {stop('notification outside its session or turn'); return}
          const updatePhase = phase
          await emit({type: 'acp.update', phase: updatePhase, native: immutable(params) as Json})
          if (updatePhase === 'turn' && params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type === 'text') {
            answer += params.update.content.text
            if (Buffer.byteLength(answer) > 1048576) stop('reply allowance exceeded')
          }
        })
        .onRequest('session/request_permission', async ({params, signal: requestSignal}) => {
          if (failed || signal.aborted || permission || phase !== 'turn' || params.sessionId !== native || ++permissionNumber > 16) {stop('permission outside its session, turn or allowance'); return cancelled}
          const options = params.options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once')
          if (!options.length || options.length > 16 || new Set(options.map(option => option.optionId)).size !== options.length) {stop('unsupported permission choices'); return cancelled}
          permission = true
          const request = 'permission-' + permissionNumber
          const aborted = AbortSignal.any([signal, requestSignal, connection!.signal])
          let listener: (() => void) | undefined
          try {
            await emit({type: 'acp.permission', request, native: immutable(params) as Json, options: immutable(options) as Json})
            for (;;) {
              aborted.throwIfAborted()
              const message = await Promise.race([port.receive(), new Promise<never>((_, reject) => {
                listener = () => reject(new Error('ACP permission cancelled'))
                aborted.addEventListener('abort', listener, {once: true})
                if (aborted.aborted) listener()
              })]).finally(() => {if (listener) aborted.removeEventListener('abort', listener)})
              const value = message.content
              if (!isObject(value) || !hasKeys(value, ['type', 'request', 'option']) || value.type !== 'acp.permission'
                || value.request !== request || !options.some(option => option.optionId === value.option)) {
                await emit({type: 'acp.input_refused', request}); continue
              }
              aborted.throwIfAborted()
              await emit({type: 'acp.permission_selected', request, option: value.option as string})
              aborted.throwIfAborted()
              return {outcome: {outcome: 'selected', optionId: value.option as string}}
            }
          } catch {cancel(); return cancelled}
          finally {permission = false}
        })
      connection = app.connect(transport.stream)
      if (signal.aborted) {stop('opening cancelled'); signal.throwIfAborted()}
      operation = 'initialize protocol'
      const initialized = await connection.agent.request('initialize', {protocolVersion: PROTOCOL_VERSION,
        clientInfo: {name: 'Berry', version: '1'}, clientCapabilities: {}})
      await emit({type: 'acp.initialized', native: immutable(initialized) as Json})
      if (initialized.protocolVersion !== PROTOCOL_VERSION || (!initialized.agentCapabilities?.loadSession && !initialized.agentCapabilities?.sessionCapabilities?.resume))
        throw new Error('ACP requires protocol v1 and explicit native load or resume support')
      if (association.native) {
        operation = 'restore native session'
        native = association.native; phase = 'history'
        if (initialized.agentCapabilities?.sessionCapabilities?.resume)
          await connection.agent.request('session/resume', {sessionId: native, cwd, mcpServers: []})
        else await connection.agent.request('session/load', {sessionId: native, cwd, mcpServers: []})
      } else {
        operation = 'create native session'
        opening = true
        const opened = await connection.agent.request('session/new', {cwd, mcpServers: []})
        if (!opened.sessionId || opened.sessionId.length > 512 || (openingSession && openingSession !== opened.sessionId)) throw new Error('ACP native session ID is invalid')
        native = opened.sessionId
        opening = false
        association = {...association, native}
        held = await this.#state.set('sessions', session, held.version, association, signal)
      }
      await tail
      await emit({type: 'acp.session', session})
      signal.throwIfAborted()
      if (failed) throw new Error('ACP setup failed')
      phase = 'turn'
      operation = 'native prompt'
      const result = await connection.agent.request('session/prompt', {sessionId: native, prompt: [{type: 'text', text}]})
      await tail
      if (failed || permission) throw new Error('ACP final response arrived before the original callbacks completed')
      phase = 'finished'
      operation = 'retain native result'
      await emit({type: 'acp.result', native: immutable(result) as Json})
      connection.close()
      operation = 'close native process'
      await transport.close()
      // Native terminal response, output admission and cleanup are all observed
      // before releasing continuity. Failure of any one keeps the claim pending.
      operation = 'release native session claim'
      await this.#state.set('sessions', session, held.version, {...association, pending: null})
      return {isError: false, content: {session, text: answer, result: immutable(result) as Json}}
    } catch (error) {
      // Preserve the failing boundary and protocol code without SDK messages,
      // bodies or native credentials. Diagnosis does not release continuity.
      const code = error instanceof RequestError && Number.isSafeInteger(error.code) ? error.code : undefined
      const reason = code === RequestError.authRequired().code ? 'native sign-in required'
        : failureReason || (signal.aborted ? 'use cancelled or expired' : 'operation failed')
      const cause = Object.assign(new Error(`ACP ${operation}: ${reason}; external message withheld`), code === undefined ? {} : {code})
      throw new Error('ACP turn did not complete with confirmed continuity. Original events remain in this call; effects may be unknown. No prompt was retried.', {cause})
    } finally {
      signal.removeEventListener('abort', cancel); clearTimeout(cancellationTimer)
      connection?.close()
      try {await transport?.close()}
      catch {this.#cleanupFailed = true; throw new Error('ACP process cleanup is unconfirmed; native continuity remains pending')}
      finally {await tail.catch(() => {})}
    }
  }
}
