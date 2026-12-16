import {randomUUID} from 'node:crypto'
import {RequestError, type InitializeResponse, type SessionNotification} from '@agentclientprotocol/sdk'
import type {InvocationContext} from '../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {State, StateEntry} from '../../runtime/history/state.ts'
import {Content} from '../../runtime/memory/content.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import type {ProcessHandle} from '../process/contract.ts'
import {isObject} from '../../utils/object.ts'
import {Semaphore} from '../../utils/semaphore.ts'
import {ACPDeadline} from './deadline.ts'
import type {ACPTimeouts} from './configuration.ts'
import {interrupted} from '../../utils/promise.ts'
import {documentValidator} from '../../utils/schema-document.ts'
import {ACPConnection, ACPReleaseUnconfirmed, type ACPInteraction} from './connection.ts'
import {readPrompt} from './prompt.ts'
import {nativeSession, NativeSessionScan, type NativeSession} from './inventory.ts'

export type ACPPlacement = Readonly<{id: string; title: string; scope: string; selection: string; cwd: string;
  peer?: Readonly<{name: string; version: string}>; embeddedBlob?: boolean;
  interaction: boolean; authentication: boolean; duration: number; timeouts?: ACPTimeouts;
  verify(cwd: string, signal: AbortSignal): Promise<void>
  launch(id: string, cwd: string, signal: AbortSignal): Promise<ProcessHandle>
  ended(id: string, signal: AbortSignal): Promise<boolean>
  retire(id: string, signal: AbortSignal): Promise<void>}>
type Resident = {connection: ACPConnection; idle?: NodeJS.Timeout}
const completed = (value: unknown): Outcome => ({status: 'completed', value: capture(value, 4 * 1048576)})
const refused = (error: unknown): Outcome => ({status: 'failed', value: {error: error instanceof RequestError ? 'ACP request refused (' + error.code + ')' : failure(error)}})
const unknown = (error: string): Outcome => ({status: 'unknown', value: {error}})

// The grant lends exactly this account's protocol, project, and native process
// owner. State records which Berry session claimed a native writer and the
// original physical use to retire; it never asserts that a prompt succeeded.
export class ACPAccount {
  readonly placement: ACPPlacement
  readonly #state: State | undefined
  readonly #lifetime = new AbortController()
  readonly #residents = new Map<string, Resident>()
  readonly #using = new Set<string>()
  readonly #inventory: NativeSessionScan
  readonly #pending = new Map<AbortSignal, Promise<Outcome>>()
  readonly #processes = new Set<string>()
  readonly #unreleased = new WeakMap<AbortSignal, string>()
  constructor(placement: ACPPlacement, state?: State) {
    this.placement = placement
    this.#state = state
    this.#inventory = new NativeSessionScan(placement.id, placement.scope, placement.cwd, (id, signal) =>
      this.#connect(id, placement.cwd, signal))
  }

  async #connect(id: string, cwd: string, signal: AbortSignal, interactive = false) {
    while (this.#processes.size >= 4) {
      signal.throwIfAborted()
      // A completed use can yield its physical slot. Busy writers and
      // inventory cursors keep their original processes until their own release.
      const idle = [...this.#residents].find(([key, held]) => held.idle && !this.#using.has(key))
      if (!idle) throw new Error('The selected ACP account has reached its native process allowance')
      await this.#drop(idle[0])
    }
    if (this.#processes.has(id)) throw new Error('This ACP process use is already held')
    this.#processes.add(id)
    try {
      const process = await this.placement.launch(id, cwd, signal)
      const connection = new ACPConnection(id, process, this.#lifetime.signal,
        interactive && this.placement.interaction ? {elicitation: {url: {}, form: {}}} : {}, () => this.#released(id))
      try {
        const handshake = await interrupted(connection.initialized, signal)
        const peer = this.placement.peer
        if (peer && (handshake.agentInfo?.name !== peer.name || handshake.agentInfo.version !== peer.version))
          throw new Error('The selected ACP connector did not identify the reviewed implementation')
        return connection
      }
      catch (error) {await connection.close(); throw error}
    } catch (error) {
      // A launch acknowledgement can be lost after the supervisor started.
      // Keep its admission slot until the original physical owner is ended.
      if (this.#processes.has(id)) {
        try {await this.#retire(id, signal)}
        catch (cause) {throw new ACPReleaseUnconfirmed(id, cause)}
      }
      throw error
    }
  }
  #selected(value: unknown): NativeSession {
    const session = nativeSession(value), grant = this.placement
    if (session.account !== grant.id || session.scope !== grant.scope || session.cwd !== grant.cwd)
      throw new Error('ACP native session is outside the selected account or project grant')
    return session
  }
  #key(session: NativeSession) {return new Content([session.scope, session.nativeId], 32768).ref}
  async #read(key: string): Promise<StateEntry> {
    if (!this.#state) throw new Error('Native ACP ownership requires the original host store')
    return (await this.#state.read([key])).entries[0]!
  }
  async #write(entry: StateEntry, value: {owner: string; process: string; operation: string} | null) {
    if (!this.#state) throw new Error('Native ACP ownership requires the original host store')
    await this.#state.write({request: new Content({key: entry.key, version: entry.version, value}, 65536).ref,
      expected: null, changes: [value === null ? {key: entry.key, version: entry.version, remove: true} : {key: entry.key, version: entry.version, value}]})
  }
  async #drop(key: string) {
    const held = this.#residents.get(key)
    if (!held) return
    clearTimeout(held.idle)
    delete held.idle
    await held.connection.close()
  }
  // Both the live handle and the placement can confirm the same process exit.
  // That receipt also ends every cursor and warm session held by this process.
  #released(id: string) {
    this.#processes.delete(id)
    this.#inventory.retired(id)
    for (const [key, held] of this.#residents) {
      if (held.connection.owner !== id) continue
      clearTimeout(held.idle)
      this.#residents.delete(key)
    }
  }
  async #retire(id: string, signal: AbortSignal) {
    await this.placement.retire(id, signal)
    this.#released(id)
  }
  #park(key: string, held: Resident) {
    this.#residents.delete(key)
    this.#residents.set(key, held)
    clearTimeout(held.idle)
    held.idle = setTimeout(() => {void this.#drop(key).catch(() => {})}, 60000)
    held.idle.unref()
  }

  #interaction(ctx: InvocationContext, signal: AbortSignal, session: string | undefined, listen: (params: SessionNotification) => Promise<void>,
    turning: () => boolean, deadline?: ACPDeadline) {
    const questions = new Semaphore(1)
    let count = 0
    let waiting: ReturnType<InvocationContext['io']['read']> | undefined
    const ask = async (event: Value, lifetime = signal) => {
      if (!this.placement.interaction || ++count > 64) return null
      const release = await questions.acquire(lifetime)
      const expires = deadline?.question()
      const stop = expires ? AbortSignal.any([lifetime, expires]) : lifetime
      const request = randomUUID()
      try {
        await ctx.io.write({type: 'acp.question', request, question: event})
        // Only one read owns the native use's lent input. If the peer
        // withdraws a question, its late reply cannot answer a later one.
        for (;;) {
          waiting ??= ctx.io.read()
          const answer = await interrupted(waiting, stop)
          waiting = undefined
          if (answer.done) return null
          if (isObject(answer.value) && answer.value.request === request && typeof answer.value.choice === 'string') return answer.value
          await ctx.io.write({type: 'acp.answer.refused', request})
        }
      } catch (error) {
        if (!stop.aborted || signal.aborted) throw error
        return null
      } finally {deadline?.enter(turning() ? 'work' : 'setup'); release()}
    }
    const interaction: ACPInteraction = {update: async params => {
      if (session !== undefined && params.sessionId !== session) throw new Error('The ACP update belongs to another session')
      deadline?.alive()
      await listen(params)
    }, permission: async (params, requestSignal) => {
      if (!turning() || session !== params.sessionId) return {outcome: {outcome: 'cancelled'}}
      const options = params.options.filter(option => option.kind === 'allow_once' || option.kind === 'reject_once')
      const reply = await ask(capture({kind: 'permission', toolCall: params.toolCall, options}, 65536), AbortSignal.any([signal, requestSignal]))
      const choice = reply?.choice
      return typeof choice === 'string' && options.some(option => option.optionId === choice)
        ? {outcome: {outcome: 'selected', optionId: choice}} : {outcome: {outcome: 'cancelled'}}
    }, elicit: async (params, method, requestSignal) => {
      const signingIn = !('sessionId' in params) && method === 'authenticate' && this.placement.authentication
      if (!signingIn && (!turning() || !('sessionId' in params) || !session || params.sessionId !== session))
        throw RequestError.invalidParams('Elicitation is outside its original request or native session')
      const stop = AbortSignal.any([signal, requestSignal])
      if (params.mode === 'url' && typeof params.url === 'string') {
        const url = new URL(params.url)
        if (url.protocol !== 'https:' || url.username || url.password) throw RequestError.invalidParams('Invalid ACP consent URL')
        const reply = await ask(capture({kind: 'url', url: url.href, message: params.message}, 32768), stop)
        return {action: reply?.choice === 'accept' ? 'accept' : 'decline'}
      }
      // Authentication credentials belong in the native provider's profile.
      // A general session form may only accept the peer's declared values.
      if (signingIn || params.mode !== 'form' || !isObject(params.requestedSchema))
        throw RequestError.invalidParams('Unsupported ACP elicitation')
      const fields = capture(params.requestedSchema, 32768)
      const validate = documentValidator(JSON.stringify(fields), true)
      const answer = await ask(capture({kind: 'form', message: params.message, schema: fields}, 65536), stop)
      if (answer?.choice !== 'accept') return {action: 'decline'}
      if (!isObject(answer.content) || validate(answer.content)) throw RequestError.invalidParams('Invalid ACP form response')
      return {action: 'accept', content: answer.content}
    }}
    const authorize = async (methods: InitializeResponse['authMethods']) => {
      if (!this.placement.authentication) return null
      // A protocol-controlled login is explicitly chosen by the user. A
      // terminal method needs an independently supplied interactive terminal.
      const options = (methods ?? []).filter(method => !('type' in method) || method.type !== 'terminal')
        .map(({id, name}) => ({id, name}))
      if (!options.length) return null
      const answer = await ask(capture({kind: 'authenticate', options}, 8192))
      return typeof answer?.choice === 'string' && options.some(option => option.id === answer.choice) ? answer.choice : null
    }
    return {interaction, authorize}
  }
  #run(ctx: InvocationContext, work: (signal: AbortSignal, deadline?: ACPDeadline) => Promise<Outcome>): Promise<Outcome> {
    const deadline = this.placement.timeouts ? new ACPDeadline(this.placement.timeouts, () => performance.now()) : undefined
    const signal = AbortSignal.any([this.#lifetime.signal, ctx.signal, AbortSignal.timeout(this.placement.duration),
      ...(deadline ? [deadline.signal] : [])])
    const pending = (async () => {
      signal.throwIfAborted()
      return work(signal, deadline)
    })().catch(error => {
      if (!(error instanceof ACPReleaseUnconfirmed)) return refused(error)
      this.#unreleased.set(ctx.signal, error.owner)
      return unknown(error.message)
    }).finally(() => {deadline?.close(); this.#pending.delete(ctx.signal)})
    this.#pending.set(ctx.signal, pending)
    return pending
  }
  list(ctx: InvocationContext) {
    return this.#run(ctx, async signal => {
      const {cursor} = ctx.input as {cursor?: string}
      return completed(await this.#inventory.page(ctx.id, cursor, signal))
    })
  }
  import(ctx: InvocationContext) {
    return this.#run(ctx, async signal => {
      const session = this.#selected((ctx.input as {session: Value}).session)
      const key = this.#key(session)
      if (this.#using.has(key)) return refused(new Error('This native session is busy'))
      this.#using.add(key)
      try {
        // Import activates ACP load with no permissions, callbacks or prompt.
        // Text published before failure remains partial original evidence.
        const prior = (await this.#read(key)).value
        if (isObject(prior) && (typeof prior.process !== 'string' || !await this.placement.ended(prior.process, signal)))
          return refused(new Error('Import cannot open this native session while its original writer is still active'))
        const connection = await this.#connect(ctx.id, session.cwd, signal)
        let updates = 0
        try {
          await connection.use({update: async params => {
            if (params.sessionId !== session.nativeId) throw new Error('ACP import returned another native session')
            await ctx.io.write(capture({type: 'session/update', ...params}, 4 * 1048576))
            updates++
          }}, () => connection.restore(session.nativeId, session.cwd, true), signal)
          return completed({session, updates})
        } finally {await connection.close()}
      } finally {this.#using.delete(key)}
    })
  }

  open(ctx: InvocationContext) {
    return this.#run(ctx, async (signal, deadline) => {
      if (!this.#state) return refused(new Error('Native ACP ownership requires the original host store'))
      const input = ctx.input as {account?: string; session?: Value}
      if (input.session !== undefined) {
        const session = this.#selected(input.session)
        return this.#use(session, ctx, signal, deadline, true, async () => completed({session}))
      }
      const {cwd, id: account, scope} = this.placement
      const connection = await this.#connect(ctx.id, cwd, signal, true)
      let transferred = false, dispatched = false
      try {
        const {interaction, authorize} = this.#interaction(ctx, signal, undefined,
          params => ctx.io.write(capture({type: 'session/update', ...params}, 4 * 1048576)), () => false, deadline)
        return await connection.use(interaction, async () => {
          const reply = await connection.setup(() => {
            dispatched = true
            return connection.newSession(cwd)
          }, authorize)
          signal.throwIfAborted()
          const session = nativeSession({account, scope, cwd, nativeId: reply.sessionId}), key = this.#key(session)
          const entry = await this.#read(key)
          if (entry.version) return unknown('The ACP peer returned a previously claimed native session')
          await this.#write(entry, {owner: ctx.sessionId, process: ctx.id, operation: ctx.id})
          signal.throwIfAborted()
          await connection.confirm(session.nativeId)
          signal.throwIfAborted()
          this.#park(key, {connection})
          transferred = true
          return completed({session})
        }, signal)
      } catch (error) {
        if (dispatched && !(error instanceof RequestError)) return unknown('Native session creation was not confirmed; no replacement was created')
        throw error
      } finally {if (!transferred) await connection.close()}
    })
  }
  async #use(session: NativeSession, ctx: InvocationContext, signal: AbortSignal, deadline: ACPDeadline | undefined, claim: boolean,
    run: (connection: ACPConnection, interaction: ACPInteraction) => Promise<Outcome>): Promise<Outcome> {
    const key = this.#key(session)
    if (this.#using.has(key)) return refused(new Error('This ACP native session has a running operation'))
    this.#using.add(key)
    try {
      const entry = await this.#read(key)
      const previous = entry.value
      if (entry.version && (!isObject(previous) || previous.owner !== ctx.sessionId || typeof previous.process !== 'string'))
        return refused(new Error('This native session already belongs to another Berry session'))
      if (!entry.version && !claim) return refused(new Error('The original native session has not been opened by this Berry session'))
      await this.placement.verify(session.cwd, signal)
      let held = this.#residents.get(key)
      if (held) clearTimeout(held.idle)
      let turning = false
      const {interaction, authorize} = this.#interaction(ctx, signal, session.nativeId,
        params => ctx.io.write(capture({type: 'session/update', ...params}, 4 * 1048576)), () => turning, deadline)
      if (!held?.connection.available) {
        await this.#drop(key)
        if (isObject(previous) && typeof previous.process === 'string') await this.#retire(previous.process, signal)
        // Publish the exact next physical launch before starting it. Recovery
        // must retire that use even if its launch acknowledgement was lost.
        await this.#write(entry, {owner: ctx.sessionId, process: ctx.id, operation: ctx.id})
        let connection: ACPConnection | undefined
        try {
          connection = await this.#connect(ctx.id, session.cwd, signal, true)
          const peer = connection
          await peer.use(interaction, () => peer.setup(() => peer.restore(session.nativeId, session.cwd, false), authorize), signal)
        } catch (error) {
          if (connection) await connection.close()
          // A rejected candidate has no native writer. Roll back only this
          // prospective claim after the exact launch owner confirms release.
          if (!entry.version && await this.placement.ended(ctx.id, signal)) {
            const current = await this.#read(key)
            if (isObject(current.value) && current.value.operation === ctx.id) await this.#write(current, null)
          }
          throw error
        }
        held = {connection}
      } else if (!claim) {
        // A warm peer belongs to its opening Call. Bind this admitted prompt
        // to its real physical owner before the first request can reach it.
        await this.#write(entry, {owner: ctx.sessionId, process: held.connection.owner, operation: ctx.id})
      }
      let parked = false
      try {
        turning = !claim
        if (turning) deadline?.enter('work')
        const result = await run(held.connection, interaction)
        if (result.status === 'completed') {this.#park(key, held); parked = true}
        return result
      } finally {if (!parked) await held.connection.close()}
    } finally {this.#using.delete(key)}
  }
  prompt(ctx: InvocationContext) {
    return this.#run(ctx, async (signal, deadline) => {
      const input = ctx.input as {session: Value; prompt: Value}, session = this.#selected(input.session)
      const blocks = readPrompt(input.prompt)
      return this.#use(session, ctx, signal, deadline, false, async (connection, interaction) => {
        const caps = (await connection.initialized).agentCapabilities?.promptCapabilities
        if (blocks.some(block => block.type === 'image' && !caps?.image || block.type === 'audio' && !caps?.audio || block.type === 'resource' && (!caps?.embeddedContext || ('blob' in block.resource && this.placement.embeddedBlob === false))))
          return refused(new Error('The selected ACP agent does not accept this content type'))
        const cancel = () => {void connection.cancel(session.nativeId).catch(() => {})}
        signal.addEventListener('abort', cancel, {once: true})
        try {
          const result = await connection.use(interaction, () => connection.prompt(session.nativeId, blocks), signal)
          return completed(result)
        } catch (error) {
          return error instanceof RequestError && [-32601, -32602, -32000].includes(error.code) ? refused(error) : unknown('The original ACP prompt may have executed; its outcome was not confirmed')
        } finally {signal.removeEventListener('abort', cancel)}
      })
    })
  }
  async recover(id: string, input: Value, signal: AbortSignal) {
    let process = id
    if (isObject(input) && input.session && this.#state) {
      const key = this.#key(this.#selected(input.session)), prior = (await this.#read(key)).value
      if (isObject(prior) && prior.operation === id && typeof prior.process === 'string') process = prior.process
    }
    await this.#retire(process, signal)
  }
  async release(lifetime: AbortSignal, signal: AbortSignal) {
    const pending = this.#pending.get(lifetime)
    if (pending) await interrupted(pending, signal)
    const original = this.#unreleased.get(lifetime)
    if (original) {
      if (this.#processes.has(original)) await this.#retire(original, signal)
      this.#unreleased.delete(lifetime)
    }
  }
  async close() {
    this.#lifetime.abort()
    await Promise.allSettled([...this.#pending.values()])
    const closed = await Promise.allSettled([this.#inventory.close(), ...[...this.#residents.keys()].map(key => this.#drop(key))])
    const remaining = await Promise.allSettled([...this.#processes].map(id => this.#retire(id, AbortSignal.timeout(35000))))
    const failures = closed.flatMap(result => result.status === 'rejected' && !(result.reason instanceof ACPReleaseUnconfirmed) ? [result.reason] : [])
    failures.push(...remaining.flatMap(result => result.status === 'rejected' ? [result.reason] : []))
    if (failures.length) throw new AggregateError(failures, 'ACP physical process release is unconfirmed')
  }
}
