import type {Storage} from '../../shared/storage.ts'
import {Api, ApiError, TransportError, type Agent, type MachineInfo, type Session, type ThreadView, type Execution, type ExecutionStatus, type Home, type PendingInstallation} from '../../shared/api.ts'
import {destination, type Destination} from '../../../machine/ports/destination.ts'
import {openDestination} from '../../shared/opening.ts'
import {ObservableState} from '../../shared/state.ts'
import {Conversation} from './conversation.ts'
import {readClientState} from './client-storage.ts'
import {logError} from '../../../utils/log.ts'

export type Snapshot = Readonly<{
  status: 'connecting' | 'connected' | 'offline' | 'closed'
  machineId?: string | undefined
  generation?: number
  revision?: number | undefined
  resettable?: boolean
  // The machine is still installing and restoring its agents.
  initializing?: boolean
  resetting?: boolean
  resetPhase?: string | undefined
  resources?: readonly string[]
  agents?: readonly Agent[]
  pending?: readonly PendingInstallation[]
  sessions?: readonly Session[]
  // The thread on view: a session's primary thread, or a thread inside it.
  threadId?: string | undefined
  agentId?: string | undefined
  executionId?: string | undefined
  execution?: ExecutionStatus | undefined
  launching?: boolean
  selecting?: boolean
  entry?: string | undefined
  home?: Home | undefined
  error?: string | undefined
  // Technical work opened by its execution: observed, never written to.
  work?: Execution | undefined
}>

export function findThread(sessions: readonly Session[] | undefined, id: string | undefined): ThreadView | undefined {
  if (id === undefined) return undefined
  for (const session of sessions ?? []) {
    if (session.id === id) return session
    const thread = session.threads.find(item => item.id === id)
    if (thread) return thread
  }
  return undefined
}

export function selectedThread(state: Snapshot): ThreadView | undefined {
  return findThread(state.sessions, state.threadId)
}

export function selectedAgent(state: Snapshot): Agent | ThreadView | undefined {
  return selectedThread(state) ?? (state.work ? undefined : state.agents?.find(agent => agent.id === state.agentId))
}

export function selectedHome(state: Snapshot): boolean {
  return state.home?.sessionId !== undefined ? state.threadId === state.home.sessionId
    : state.home?.agentId !== undefined && !state.threadId && state.agentId === state.home.agentId
}

const errorText = (error: unknown) => error instanceof Error ? error.message : 'The machine could not be reached'
const retryable = (error: unknown) => error === undefined || error instanceof TypeError || error instanceof TransportError
  || error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
  || error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500)
const pause = (milliseconds: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => {clearTimeout(timer); reject(signal.reason)}
  const timer = setTimeout(() => {signal.removeEventListener('abort', abort); resolve()}, milliseconds)
  signal.addEventListener('abort', abort, {once: true})
})

// Owns the verified machine connection, catalog observation and selected work.
// Conversation is an optional collaborator, never the shell's base interface.
export class Client extends ObservableState<Snapshot> {
  readonly #api: Api
  readonly #storage: Storage
  readonly #identity: () => string
  readonly #viewId: string
  #lifetime = new AbortController()
  #writes: Promise<void> = Promise.resolve()
  #destination: Destination | undefined
  #expected: Pick<Destination, 'machineId' | 'generation'> | undefined
  #selected: string | undefined
  #work: string | undefined
  #conversation: Conversation | undefined
  #unsubscribe: (() => void) | undefined
  #resetWait: AbortController | undefined
  #refreshing: Promise<void> | undefined

  constructor(api: Api, storage: Storage, identity: () => string, viewId = 'main', initial?: Destination) {
    super({status: 'connecting'})
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(viewId)) throw new Error('Invalid view identity')
    this.#api = api; this.#storage = storage; this.#identity = identity; this.#viewId = viewId
    this.#destination = initial === undefined ? undefined : destination(initial)
    this.#expected = this.#destination
  }
  get conversation(): Conversation | undefined {return this.#conversation}
  observeHost(state: {status: string; phase: string; error?: string}): void {
    if (!this.state.resetting) return
    if (state.status === 'Failed') this.#resetWait?.abort(new Error(state.error ?? 'Local machine stopped during reset'))
    else this.publish({resetPhase: state.phase})
  }

  #scope(machineId: string): string {return this.#viewId === 'main' ? machineId : `${machineId}/views/${this.#viewId}`}
  #write(key: string, text: string): Promise<void> {
    const write = this.#writes.catch(() => {}).then(() => this.#storage.write(key, text))
    this.#writes = write
    return write
  }
  async #detach(): Promise<void> {
    const conversation = this.#conversation
    const lifetime = this.#lifetime
    conversation?.close()
    await conversation?.flush()
    if (this.#conversation !== conversation || this.#lifetime !== lifetime) return
    this.#unsubscribe?.(); this.#unsubscribe = undefined
    this.#conversation = undefined
  }

  async connect(open = false): Promise<void> {
    const log = this.#api.log.scope('client'), started = log.time()
    log.emit('info', 'connection.started')
    this.#lifetime.abort()
    const lifetime = this.#lifetime = new AbortController()
    let verified = false
    this.publish({status: 'connecting', error: undefined})
    // Suspend input immediately, but retain the draft owner until the verified
    // destination is known. Reconnecting must not replace an unsaved draft.
    this.#conversation?.close()
    let failures = 0
    while (!lifetime.signal.aborted) try {
      const info = await this.#api.info(lifetime.signal)
      if (this.#expected && (info.machineId !== this.#expected.machineId || info.generation !== this.#expected.generation))
        throw new Error('Destination belongs to another machine or generation')
      const requested = this.#destination
      if (this.#destination) {
        const target = this.#destination
        this.#selected = await openDestination(this.#api, target, lifetime.signal)
        this.#work = target.kind==='execution' ? this.#selected : undefined
        lifetime.signal.throwIfAborted()
        this.#destination = undefined
      }
      if (this.state.machineId && this.state.machineId !== info.machineId)
        throw new Error('Connected machine identity changed; open the intended machine explicitly')
      verified = true
      let sessions = await this.#api.sessions(lifetime.signal)
      await this.#writes.catch(() => {})
      lifetime.signal.throwIfAborted()
      const machine = {status: 'connected' as const, machineId: info.machineId, generation: info.generation, revision: info.revision,
        resettable: info.resettable, initializing: info.initializing === true, resources: info.resources ?? [], entry: info.entry, home: info.home,
        agents: info.agents, pending: info.pending ?? []}
      if (this.#work) {
        const work = await this.#api.inspect(this.#work, lifetime.signal), execution = await this.#api.status(this.#work, lifetime.signal)
        lifetime.signal.throwIfAborted()
        await this.#detach()
        this.publish({...machine, sessions, threadId: undefined, agentId: undefined, executionId: work.id, execution, work, selecting: false})
        log.emit('info', 'connection.ready', {machineId: info.machineId, generation: info.generation, executionId: work.id, durationMs: log.elapsed(started)})
        void this.#observeAgents(lifetime.signal)
        return
      }
      const scope = this.#scope(info.machineId)
      const selected = this.#selected ?? (this.#viewId === 'main' ? info.home?.sessionId : undefined)
        ?? await readClientState(this.#storage, `${scope}/selected-agent`, this.#api.url) ?? info.entry
      lifetime.signal.throwIfAborted()
      let thread = findThread(sessions, selected)
      const listed = info.agents.find(agent => thread ? agent.sessionId === thread.id || agent.id === thread.agentId : agent.id === selected)
      if (requested && !thread && !listed) throw new Error('Thread was not found')
      thread ??= findThread(sessions, listed?.sessionId)
      const agent: Agent | undefined = thread ? {...thread, id: thread.agentId ?? listed?.id ?? thread.id,
        ...(listed?.sessionId === thread.id ? {sessionId: thread.id} : {})} : listed ?? info.agents.find(agent => agent.id === info.entry)
      if (!agent) {
        await this.#detach()
        this.#selected = undefined
        this.publish({...machine, sessions, threadId: undefined, agentId: undefined, executionId: undefined,
          execution: undefined, work: undefined, selecting: false})
        log.emit('info', 'connection.ready', {machineId: info.machineId, generation: info.generation, durationMs: log.elapsed(started)})
        void this.#observeAgents(lifetime.signal)
        return
      }
      // An agent's default conversation is a session; opening it here creates
      // it when the person asked to open it and it does not exist yet.
      if (!thread && agent.conversation && (agent.sessionId || open && agent.available)) {
        const opened = agent.sessionId ?? (await this.#api.openAgent(agent.id, lifetime.signal)).sessionId
        sessions = await this.#api.sessions(lifetime.signal)
        thread = findThread(sessions, opened)
        if (!thread) throw new Error('Opened session was not found; no draft or pending input was moved')
      }
      const id = thread?.executionId
      lifetime.signal.throwIfAborted()
      const previous = this.#conversation?.snapshot()
      const adoptingHome = this.#viewId === 'main' && !this.#expected && !previous?.threadId
        && previous?.agentId === info.home?.agentId && thread?.id !== undefined && thread.id === info.home?.sessionId
      const reuse = agent.conversation && previous?.machineId === info.machineId && previous.generation === info.generation
        && previous.agentId === agent.id && (previous.threadId === thread?.id || !previous.threadId && (open || adoptingHome))
      if (!reuse) await this.#conversation?.flush()
      lifetime.signal.throwIfAborted()
      this.#selected = thread?.id ?? agent.id
      await this.#write(`${scope}/selected-agent`, this.#selected)
      lifetime.signal.throwIfAborted()
      if (!reuse) await this.#detach()
      lifetime.signal.throwIfAborted()
      // A conversation's History/authentication can take longer than the
      // machine connection. Keep other agents and navigation usable meanwhile.
      this.publish({...machine, sessions, threadId: thread?.id, agentId: agent.id, executionId: id, execution: undefined, work: undefined})
      if (agent.conversation) {
        const conversation: Conversation = this.#conversation ?? new Conversation(this.#api, this.#storage, this.#identity, this.#viewId, async () => {
          if (this.#conversation !== conversation) return
          await this.connect(true)
          return this.state.agentId === agent.id ? this.#conversation : undefined
        })
        this.#conversation = conversation
        this.#unsubscribe?.()
        this.#unsubscribe = conversation.subscribe(() => {
          if (this.#conversation !== conversation) return
          const state = conversation.snapshot()
          if (state.execution !== this.state.execution || state.executionId !== this.state.executionId)
            this.publish({execution: state.execution, executionId: state.executionId})
        })
        await conversation.connect({machineId: info.machineId, generation: info.generation, agent,
          ...(thread ? {thread} : {}), opened: open && selected === agent.id || adoptingHome, startup: agent.id === info.entry})
        lifetime.signal.throwIfAborted()
      } else {
        if (id) this.publish({execution: await this.#api.status(id, lifetime.signal)})
      }
      lifetime.signal.throwIfAborted()
      this.publish({status: 'connected', selecting: false})
      log.emit('info', 'connection.ready', {machineId: info.machineId, generation: info.generation,
        executionId: id, durationMs: log.elapsed(started)})
      void this.#observeAgents(lifetime.signal)
      return
    } catch (error) {
      if (verified && !lifetime.signal.aborted && !retryable(error)) {
        this.publish({status: 'connected', selecting: false, error: errorText(error)})
        void this.#observeAgents(lifetime.signal)
        return
      }
      if (!await this.#retry(error, ++failures, lifetime.signal)) return
    }
  }

  async select(id: string): Promise<void> {
    if (this.state.resetting || !this.state.agents?.some(agent => agent.id === id && agent.conversation && (agent.available || agent.preparing))) return
    this.#selected = id
    this.#work = undefined
    this.publish({selecting: true})
    await this.connect(true)
  }

  async selectSession(id: string): Promise<void> {
    if (this.state.resetting || !this.state.sessions?.some(item => item.id === id)) return
    this.#selected = id
    this.#work = undefined
    this.publish({selecting: true})
    await this.connect()
  }

  async selectHome(): Promise<void> {
    const id = this.state.home?.sessionId
    if (id && id !== this.state.threadId) await this.selectSession(id)
    else if (!id && this.state.home?.agentId && this.state.home.agentId !== this.state.agentId)
      await this.select(this.state.home.agentId)
  }

  async openHome(): Promise<void> {
    const home = this.state.home
    if (this.state.status !== 'connected' || this.state.resetting || this.state.selecting
      || home?.sessionId || !home?.agentId) return
    await this.select(home.agentId)
    await this.refreshAgents()
  }

  async launch(id: string): Promise<void> {
    if (this.state.status !== 'connected' || this.state.resetting || this.state.launching
      || !this.state.agents?.some(agent => agent.id === id && agent.available && (agent.conversation || agent.acceptsEmptyInput))) return
    const signal = this.#lifetime.signal
    this.publish({ launching: true, error: undefined })
    try {
      const key = `${this.#scope(this.state.machineId!)}/${this.state.generation}/launch/${id}`
      const requestId = await readClientState(this.#storage, key, this.#api.url) || this.#identity()
      await this.#write(key, requestId)
      signal.throwIfAborted()
      const {sessionId} = await this.#api.startAgent(id, requestId, signal)
      signal.throwIfAborted()
      this.#selected = sessionId
      this.#work = undefined
      this.publish({selecting: true})
      await this.connect()
      // Clear only after selection is durable; an interrupted acknowledgement
      // or reconnect reuses the same idempotent start request.
      if (this.state.threadId === sessionId) await this.#write(key, '')
    } catch (error) {
      if (!signal.aborted) this.publish({ error: errorText(error) })
    } finally { this.publish({ launching: false }) }
  }

  async present(value: Destination): Promise<void> {
    this.#destination = destination(value)
    this.#expected = this.#destination
    this.publish({selecting: true})
    await this.connect()
  }

  async refreshAgents(reportError = true, observed?: MachineInfo): Promise<void> {
    while (this.#refreshing) {
      await this.#refreshing
      // A queued stream observation may predate the completed refresh.
      observed = undefined
    }
    const refreshing = Promise.resolve().then(() => this.#refreshAgents(reportError, observed))
    this.#refreshing = refreshing
    try {await refreshing}
    finally {if (this.#refreshing === refreshing) this.#refreshing = undefined}
  }

  async #refreshAgents(reportError: boolean, observed?: MachineInfo): Promise<void> {
    // connect owns initial identity verification. Navigation and wake-up reads
    // may refresh only its established scope and original lifetime.
    const scope = this.state
    if (scope.status !== 'connected') return
    const lifetime = this.#lifetime, signal = lifetime.signal
    try {
      const info = observed ?? await this.#api.info(signal)
      signal.throwIfAborted()
      if (info.machineId !== scope.machineId || info.generation !== scope.generation) {
        await this.#detach()
        signal.throwIfAborted()
        this.publish({status: 'offline', error: 'Connected machine identity or generation changed; reconnect to verify the destination'})
        lifetime.abort()
        throw new Error('Connected machine identity or generation changed; reconnect to verify the destination')
      }
      const sessions = await this.#api.sessions(signal)
      signal.throwIfAborted()
      // Restoration may expose an agent before its existing Home is ready.
      // Adopt only that same unopened launcher, retaining its Conversation and
      // draft. Observation cannot create work or replace another selected view.
      // A view that connected while the machine was still installing its agents
      // has nothing selected; it opens Home once the machine publishes it.
      const launcher = this.#conversation?.snapshot(), unselected = !this.#selected && !this.#conversation
      const unopenedHome = launcher && !launcher.threadId && launcher.agentId === info.home?.agentId
        && this.#selected === launcher.agentId && !launcher.sending && !launcher.pending
      if (this.#viewId === 'main' && !this.#expected && !this.#work && (unselected || unopenedHome)
        && (info.home?.sessionId ? sessions.some(session => session.id === info.home!.sessionId && session.available)
          : unselected && info.agents.some(agent => agent.id === info.home?.agentId && agent.available))) {
        await this.connect()
        return
      }
      this.publish({revision: info.revision, initializing: info.initializing === true, agents: info.agents, pending: info.pending ?? [], sessions, entry: info.entry, home: info.home, resources: info.resources ?? []})
      if (this.#work) {
        const execution = await this.#api.status(this.#work, signal)
        signal.throwIfAborted()
        this.publish({execution})
        return
      }
      const selected = findThread(sessions, this.state.threadId)
      if (selected) {
        if (this.#conversation) await this.#conversation.update(selected)
        else {
          const execution = await this.#api.status(selected.executionId, signal)
          signal.throwIfAborted()
          this.publish({execution, executionId: execution.id})
        }
      }
    } catch (error) {
      if (!signal.aborted && (reportError || !retryable(error))) this.publish({error: errorText(error)})
    }
  }

  // Sessions may be opened by another agent or client while this client
  // is observing. Observation cannot start work, select a view or change its draft.
  async #observeAgents(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      try {
        for await (const info of this.#api.observeInfo(signal)) {
          signal.throwIfAborted()
          if (this.state.status === 'connected') await this.refreshAgents(false, info)
          failures = 0
        }
      } catch (error) {
        if (signal.aborted) return
        if (!retryable(error)) {this.publish({error: errorText(error)}); return}
      }
      await pause(Math.min(500 * 2 ** Math.min(failures++, 6), 30_000), signal).catch(() => {})
    }
  }

  // Ends the thread on view for good: a session's primary thread ends every
  // thread of the session. Its history stays.
  async closeThread(): Promise<void> {
    const id = this.state.threadId
    if (!id || this.state.status !== 'connected' || this.state.resetting) return
    const signal = this.#lifetime.signal
    try {
      await this.#api.close(id, signal)
      await this.refreshAgents()
    } catch (error) {
      if (!signal.aborted) this.publish({error: errorText(error)})
    }
  }

  async removeAgent(id: string): Promise<void> {
    const selected = this.state.agents?.find(agent => agent.id === id)?.selection
    if (!selected || this.state.resetting) return
    const signal = this.#lifetime.signal
    try {
      await this.#api.selectInstallation(selected.id, selected.version, null, signal)
      await this.refreshAgents()
    } catch (error) {
      if (!signal.aborted) this.publish({error: errorText(error)})
    }
  }

  async #retry(error: unknown, failures: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    this.#api.log.scope('client').emit('warn', 'connection.lost', {...logError(error), attempt: failures,
      machineId: this.state.machineId, outcome: retryable(error) ? 'retrying' : 'failed'})
    if (!retryable(error)) {
      this.publish({ status: 'offline', error: errorText(error) })
      return false
    }
    this.publish({ status: failures < 5 ? 'connecting' : 'offline', error: undefined })
    await pause(Math.min(500 * 2 ** Math.min(failures - 1, 6), 30_000), signal).catch(() => {})
    return !signal.aborted
  }

  async reset(): Promise<void> {
    const { generation, machineId, resettable, resetting } = this.state
    if (!resettable || resetting || generation === undefined) return
    this.#lifetime.abort()
    const lifetime = this.#lifetime = new AbortController()
    const waiting = this.#resetWait = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, waiting.signal, AbortSignal.timeout(60_000)])
    this.publish({ status: 'connecting', resetting: true, resetPhase: undefined, error: undefined })
    try {
      await this.#detach()
      try { await this.#api.reset(generation, signal) }
      catch (error) {
        // Reconcile a lost acknowledgement, but never retry the destructive POST.
        if (error instanceof ApiError && error.status < 500 && error.status !== 409) throw error
      }
      for (;;) {
        signal.throwIfAborted()
        let info: Awaited<ReturnType<Api['info']>> | undefined
        try { info = await this.#api.info(signal) } catch { signal.throwIfAborted() }
        if (info && info.machineId === machineId && info.generation > generation) {
          if (this.#expected) this.#expected = {machineId: info.machineId, generation: info.generation}
          break
        }
        await pause(250, signal)
      }
      await this.#writes.catch(() => {})
      const scope = this.#scope(machineId!)
      const keys = new Set([scope, ...(this.state.agents ?? []).map(agent => `${scope}/agents/${agent.id}`),
        ...(this.state.sessions ?? []).flatMap(session => [session, ...session.threads]).map(thread => `${scope}/threads/${thread.id}`)])
      for (const key of keys) await this.#storage.write(key, JSON.stringify({draft: {text: '', attachments: []}}))
      await this.#storage.write(`${scope}/selected-agent`, '')
      this.#selected = undefined
      this.#work = undefined
      this.#destination = undefined
      signal.throwIfAborted()
      await this.connect()
    } catch (error) {
      if (!lifetime.signal.aborted) this.publish({ status: 'offline', error: `The machine could not finish resetting: ${errorText(error)}` })
    } finally { this.#resetWait = undefined; this.publish({ resetting: false, resetPhase: undefined }) }
  }

  refresh(): void {
    if (this.state.status === 'closed' || this.state.resetting) return
    this.#conversation?.refresh()
    void this.refreshAgents(false)
  }
  close(): void {
    this.#lifetime.abort()
    void this.#detach().catch(() => {})
    this.publish({status: 'closed'})
  }
}
