import { Api, ApiError, TransportError, type Agent, type Instance, type Execution, type Page, type Home } from '../../shared/api.ts'
import type { Json } from '../../../machine/memory/value.ts'
import {readPresentation} from '../../../machine/ui/content.ts'
import { readContent, type Part } from '../../../machine/ports/content.ts'
import {destination, type Destination} from '../../shared/destination.ts'
import {openDestination} from '../../shared/opening.ts'

export interface Storage {
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
}
export type Draft = Readonly<{ text: string; attachments: readonly Part[] }>
type Pending = Readonly<{ id: string; content: Json }>
type Saved = Readonly<{ generation?: number; executionId?: string | undefined; draft: Draft; pending?: Pending | undefined }>
export type ResponseSource=Readonly<{executionId:string;recordId:string}>
// A progress message groups the lines that connected work reported through the
// conversation's port: the builder's commentary, not the assistant's answer.
export type MessageView = Readonly<{ id: string; role: 'user' | 'assistant'; content: Json; source?:ResponseSource }>
  | Readonly<{ id: string; role: 'progress'; content: readonly string[] }>
export type Snapshot = Readonly<{
  status: 'connecting' | 'connected' | 'offline' | 'closed'
  machineId?: string | undefined
  generation?: number
  resettable?: boolean
  resetting?: boolean
  resources?: readonly string[]
  agents?: readonly Agent[]
  instances?: readonly Instance[]
  instanceId?: string | undefined
  launching?: boolean
  selecting?: boolean
  entry?: string | undefined
  home?: Home | undefined
  agentId?: string | undefined
  executionId?: string | undefined
  execution?: Execution | undefined
  messages: readonly MessageView[]
  preview: string
  previewSource?:ResponseSource | undefined
  draft: Draft
  pending?: Pending | undefined
  sending: boolean
  error?: string | undefined
}>

export function selectedAgent(state: Snapshot): Agent | Instance | undefined {
  return state.instances?.find(instance => instance.id === state.instanceId)
    ?? state.agents?.find(agent => agent.id === state.agentId)
}

const empty: Draft = { text: '', attachments: [] }
const errorText = (error: unknown) => error instanceof Error ? error.message : 'The machine could not be reached'
const retryable = (error: unknown) => error === undefined || error instanceof TypeError || error instanceof TransportError
  || error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
  || error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500)
const completed = (value: Json): { id: string; content: Json } | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('type' in value) || value.type !== 'response.completed' || !('response' in value)) return undefined
  const response = value.response
  if (!response || typeof response !== 'object' || Array.isArray(response) || !('id' in response) || typeof response.id !== 'string' || !Object.hasOwn(response, 'content')) return undefined
  return response as { id: string; content: Json }
}
const pause = (milliseconds: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
  signal.addEventListener('abort', abort, { once: true })
})

export class Conversation {
  readonly #api: Api
  readonly #storage: Storage
  readonly #identity: () => string
  readonly #viewId: string
  #destination: Destination | undefined
  #expected: Pick<Destination, 'machineId' | 'generation'> | undefined
  readonly #listeners = new Set<() => void>()
  #lifetime = new AbortController()
  #stream: AbortController | undefined
  #key: string | undefined
  #selected: string | undefined
  #saved: Saved = { draft: empty }
  #snapshot: Snapshot = { status: 'connecting', messages: [], preview: '', draft: empty, sending: false }
  #cursor = 0
  readonly #livePresentations = new Set<string>()
  readonly #openedPresentations = new Set<string>()
  #previewId: string | undefined
  #previewSource:ResponseSource | undefined
  #writes: Promise<void> = Promise.resolve()

  constructor(api: Api, storage: Storage, identity: () => string, viewId = 'main', initial?: Destination) {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(viewId)) throw new Error('Invalid view identity')
    this.#api = api; this.#storage = storage; this.#identity = identity; this.#viewId = viewId
    this.#destination = initial === undefined ? undefined : destination(initial)
    this.#expected = this.#destination
  }
  #scope(machineId: string): string {
    const scope = `${this.#api.url}/${machineId}`
    return this.#viewId === 'main' ? scope : `${scope}/views/${this.#viewId}`
  }
  // Presentation freshness is a disposable client fact, never an authored flag.
  // Claim once so switching views or closing a component cannot auto-open it again.
  claimPresentation(messageId: string, index: number): boolean {
    const key = `${messageId}/${index}`
    if (!this.#livePresentations.has(messageId) || this.#openedPresentations.has(key)) return false
    this.#openedPresentations.add(key)
    return true
  }
  snapshot = (): Snapshot => this.#snapshot
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  #publish(change: Partial<Snapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change }
    for (const listener of this.#listeners) listener()
  }
  #save(): Promise<void> {
    if (!this.#key) return Promise.reject(new Error('Connect before editing a message'))
    return this.#write(this.#key, JSON.stringify(this.#saved))
  }
  #write(key: string, text: string): Promise<void> {
    const write = this.#writes.catch(() => {}).then(() => this.#storage.write(key, text))
    this.#writes = write
    return write
  }

  #decode(text: string | null): Saved {
    const saved = text === null ? {draft: empty} : JSON.parse(text) as Saved
    if (!saved || !saved.draft || typeof saved.draft.text !== 'string' || !Array.isArray(saved.draft.attachments)
      || saved.executionId !== undefined && typeof saved.executionId !== 'string'
      || saved.generation !== undefined && (!Number.isSafeInteger(saved.generation) || saved.generation < 0)
      || saved.pending !== undefined && (typeof saved.pending.id !== 'string' || !Object.hasOwn(saved.pending, 'content')))
      throw new Error('Saved conversation could not be read')
    return saved
  }

  #current(saved: Saved, generation: number): boolean {
    if (saved.generation !== undefined) return saved.generation === generation
    const sequence = saved.executionId?.split('/execution/')[1]
    return generation === 0 || sequence !== undefined && Number(sequence) > generation
  }

  async #belongs(executionId: string, instanceId: string, signal: AbortSignal): Promise<boolean> {
    try {
      const chain = await this.#chain(await this.#api.inspect(executionId, signal), signal)
      return chain[0]!.id === instanceId
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false
      throw error
    }
  }

  async #draft(scope: string, agent: Agent, instance: Instance | undefined, generation: number, signal: AbortSignal,
    opened: boolean, startup: boolean): Promise<{key: string; saved: Saved; transferred?: string}> {
    const launcher = `${scope}/agents/${agent.id}`, key = instance ? `${scope}/instances/${instance.id}` : launcher
    if (key === this.#key) return {key, saved: this.#current(this.#saved, generation) ? this.#saved : {draft: empty}}
    const text = await this.#storage.read(key)
    signal.throwIfAborted()
    if (text !== null) {
      const saved = this.#decode(text)
      if (!this.#current(saved, generation)) return {key, saved: {draft: empty}}
      if (instance && saved.executionId !== undefined && !await this.#belongs(saved.executionId, instance.id, signal))
        throw new Error('Saved conversation belongs to another instance; its draft and pending input were not changed')
      return {key, saved}
    }
    for (const source of instance ? [launcher, scope] : startup ? [scope] : []) {
      const original = source === this.#key ? JSON.stringify(this.#saved) : await this.#storage.read(source)
      signal.throwIfAborted()
      if (original === null) continue
      let saved = this.#decode(original)
      if (!this.#current(saved, generation)) continue
      const belongs = instance ? saved.executionId !== undefined ? await this.#belongs(saved.executionId, instance.id, signal)
        : source === launcher && opened : saved.executionId === undefined
      signal.throwIfAborted()
      if (!belongs) continue
      // Edits may continue while reconnecting to this same owner. A storage
      // snapshot taken before lineage observation must not erase those edits.
      if (source === this.#key) saved = this.#saved
      return {key, saved, transferred: source}
    }
    return {key, saved: {draft: empty}}
  }

  async connect(open = false): Promise<void> {
    this.#livePresentations.clear()
    this.#lifetime.abort()
    this.#stream?.abort()
    this.#stream = undefined
    const lifetime = this.#lifetime = new AbortController()
    this.#publish({ status: 'connecting', error: undefined })
    let failures = 0
    while (!lifetime.signal.aborted) try {
      const info = await this.#api.info(lifetime.signal)
      if (this.#expected && (info.machineId !== this.#expected.machineId || info.generation !== this.#expected.generation))
        throw new Error('Destination belongs to another machine or generation')
      if (this.#destination) {
        const target = this.#destination
        this.#selected = await openDestination(this.#api, target, lifetime.signal)
        lifetime.signal.throwIfAborted()
        this.#destination = undefined
      }
      let instances = await this.#api.instances(lifetime.signal)
      await this.#writes.catch(() => {})
      lifetime.signal.throwIfAborted()
      const scope = this.#scope(info.machineId)
      const selected = this.#selected ?? (this.#viewId === 'main' ? info.home?.instanceId : undefined)
        ?? await this.#storage.read(`${scope}/selected-agent`) ?? info.entry
      lifetime.signal.throwIfAborted()
      let instance = instances.find(item => item.id === selected)
      const listed = info.agents.find(agent => instance ? agent.instanceId === instance.id || agent.id === instance.agentId : agent.id === selected)
      if (this.#expected && !instance && !listed) throw new Error('Agent instance was not found')
      instance ??= instances.find(item => item.id === listed?.instanceId)
      const agent: Agent | undefined = instance ? {...instance, id: instance.agentId ?? listed?.id ?? instance.id,
        ...(listed?.instanceId === instance.id ? {instanceId: instance.id} : {})} : listed ?? info.agents.find(agent => agent.id === info.entry)
      if (!agent) {
        this.#selected = undefined
        this.#key = undefined
        this.#saved = {draft: empty}
        this.#publish({status: 'connected', machineId: info.machineId, generation: info.generation, resettable: info.resettable,
          resources: info.resources ?? [], entry: info.entry, home: info.home, agents: info.agents, instances, instanceId: undefined,
          agentId: undefined, executionId: undefined, execution: undefined, messages: [], preview: '',
          draft: empty, pending: undefined, sending: false, selecting: false})
        void this.#observeAgents(lifetime.signal)
        return
      }
      let id = instance?.executionId ?? (agent.conversation ? agent.executionId ?? (open && agent.available ? await this.#api.openAgent(agent.id, lifetime.signal) : undefined) : undefined)
      if (id && !instance) {
        instances = await this.#api.instances(lifetime.signal)
        instance = instances.find(item => item.executionId === id || item.id === id)
        if (!instance) {
          const chain = await this.#chain(await this.#api.inspect(id, lifetime.signal), lifetime.signal)
          instance = instances.find(item => item.id === chain[0]!.id)
        }
        if (!instance) throw new Error('Opened agent instance was not found; no draft or pending input was moved')
        id = instance.executionId
      }
      lifetime.signal.throwIfAborted()
      const held = await this.#draft(scope, agent, instance, info.generation, lifetime.signal, open && selected === agent.id, agent.id === info.entry)
      lifetime.signal.throwIfAborted()
      const saved = held.key === this.#key && this.#current(this.#saved, info.generation) ? this.#saved : held.saved
      this.#selected = instance?.id ?? agent.id
      this.#key = held.key
      this.#saved = {...saved, generation: info.generation, executionId: id}
      await this.#write(`${scope}/selected-agent`, this.#selected)
      lifetime.signal.throwIfAborted()
      this.#cursor = 0
      this.#previewId = undefined
      this.#previewSource=undefined
      this.#publish({ machineId: info.machineId, generation: info.generation, resettable: info.resettable,
        resources: info.resources ?? [], entry: info.entry, home: info.home, agents: info.agents, instances, instanceId: instance?.id, agentId: agent.id, executionId: id, execution: undefined, messages: [], preview: '', selecting: false,
        draft: this.#saved.draft, pending: this.#saved.pending, sending: false })
      await this.#save()
      lifetime.signal.throwIfAborted()
      // Retire only a source actually transferred after verifying its owner,
      // and only after the complete destination record is durable.
      if (held.transferred) await this.#write(held.transferred, JSON.stringify({draft: empty, generation: info.generation}))
      lifetime.signal.throwIfAborted()
      if (id) {
        const execution = await this.#api.inspect(id, lifetime.signal)
        if (agent.conversation) {
          await this.#history(execution, lifetime.signal)
          for (;;) {
            const page = await this.#api.read(id, this.#cursor, lifetime.signal)
            lifetime.signal.throwIfAborted()
            if (page.more && page.cursor <= this.#cursor) throw new Error('Conversation history did not advance')
            this.#apply(page,execution.id)
            if (!page.more) break
          }
        }
        lifetime.signal.throwIfAborted()
        this.#publish({ execution })
      }
      this.#publish({ status: 'connected' })
      if (id && agent.conversation) this.#observe(id, lifetime.signal)
      void this.#observeAgents(lifetime.signal)
      return
    } catch (error) {
      if (!await this.#retry(error, ++failures, lifetime.signal)) return
    }
  }

  async select(id: string): Promise<void> {
    if (this.#snapshot.resetting || !this.#snapshot.agents?.some(agent => agent.id === id && agent.conversation && agent.available)) return
    this.#selected = id
    this.#publish({selecting: true})
    await this.connect(true)
  }

  async selectInstance(id: string): Promise<void> {
    if (this.#snapshot.resetting || !this.#snapshot.instances?.some(item => item.id === id)) return
    this.#selected = id
    this.#publish({selecting: true})
    await this.connect()
  }

  async selectHome(): Promise<void> {
    const id = this.#snapshot.home?.instanceId
    if (id && id !== this.#snapshot.instanceId) await this.selectInstance(id)
  }

  async launch(id: string): Promise<void> {
    if (this.#snapshot.status !== 'connected' || this.#snapshot.resetting || this.#snapshot.launching
      || !this.#snapshot.agents?.some(agent => agent.id === id && agent.available && agent.conversation)) return
    const signal = this.#lifetime.signal
    this.#publish({ launching: true, error: undefined })
    try {
      const key = `${this.#scope(this.#snapshot.machineId!)}/${this.#snapshot.generation}/launch/${id}`
      const requestId = await this.#storage.read(key) || this.#identity()
      await this.#write(key, requestId)
      signal.throwIfAborted()
      const instance = await this.#api.startAgent(id, requestId, signal)
      signal.throwIfAborted()
      this.#selected = instance
      this.#publish({selecting: true})
      await this.connect()
      // Clear only after selection is durable; an interrupted acknowledgement
      // or reconnect reuses the same idempotent start request.
      if (this.#snapshot.instanceId === instance) await this.#write(key, '')
    } catch (error) {
      if (!signal.aborted) this.#publish({ error: errorText(error) })
    } finally { this.#publish({ launching: false }) }
  }

  async present(value: Destination): Promise<void> {
    this.#destination = destination(value)
    this.#expected = this.#destination
    this.#publish({selecting: true})
    await this.connect()
  }

  async refreshAgents(reportError = true): Promise<void> {
    const signal = this.#lifetime.signal
    try {
      const info = await this.#api.info(signal)
      const instances = await this.#api.instances(signal)
      signal.throwIfAborted()
      if (info.machineId === this.#snapshot.machineId) {
        this.#publish({ agents: info.agents, instances, entry: info.entry, home: info.home })
        const selected=instances.find(item=>item.id===this.#snapshot.instanceId)
        // Another client or a bound UI action may continue the selected instance.
        // Reopen its retained chain through the same read-only history path;
        // never resume work, change selection or manufacture a user message.
        if (selected?.conversation && selected.executionId!==this.#snapshot.executionId
          && !this.#snapshot.sending && !this.#snapshot.selecting) await this.connect()
      }
    } catch (error) {
      if (!signal.aborted && (reportError || !retryable(error))) this.#publish({ error: errorText(error) })
    }
  }

  // Instances may be opened by another agent or client while this conversation
  // is idle. Observation cannot start work, select a view or change its draft.
  async #observeAgents(signal: AbortSignal): Promise<void> {
    try {
      while (!signal.aborted) {
        await pause(1000, signal)
        if (this.#snapshot.status === 'connected') await this.refreshAgents(false)
      }
    } catch (error) { if (!signal.aborted) this.#publish({error: errorText(error)}) }
  }

  async removeAgent(id: string): Promise<void> {
    const selected = this.#snapshot.agents?.find(agent => agent.id === id)?.selection
    if (!selected || this.#snapshot.resetting) return
    const signal = this.#lifetime.signal
    try {
      await this.#api.selectInstallation(selected.id, selected.version, null, signal)
      await this.refreshAgents()
    } catch (error) {
      if (!signal.aborted) this.#publish({error: errorText(error)})
    }
  }

  refresh(): void {
    // A wake-up replaces only observation. An in-flight submission keeps its
    // lifetime and receipt identity, and the rendered chat keeps its cursor.
    if (this.#snapshot.status === 'closed' || this.#snapshot.resetting
      || this.#snapshot.status === 'offline' && this.#snapshot.error) return
    const id = this.#snapshot.executionId
    if (id && this.#stream) this.#observe(id, this.#lifetime.signal)
  }

  async #retry(error: unknown, failures: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    if (!retryable(error)) {
      this.#publish({ status: 'offline', error: errorText(error) })
      return false
    }
    this.#publish({ status: failures < 5 ? 'connecting' : 'offline', error: undefined })
    await pause(Math.min(500 * 2 ** Math.min(failures - 1, 6), 30_000), signal).catch(() => {})
    return !signal.aborted
  }

  async edit(draft: Draft): Promise<void> {
    if (this.#snapshot.resetting || this.#snapshot.selecting) return
    this.#saved = { ...this.#saved, draft }
    this.#publish({ draft })
    try { await this.#save() } catch (error) { this.#publish({ error: `Draft not saved: ${errorText(error)}` }) }
  }

  async send(): Promise<void> {
    let id = this.#snapshot.executionId
    const agent = selectedAgent(this.#snapshot)
    if (!agent?.conversation || !agent.available || this.#snapshot.status !== 'connected' || this.#snapshot.sending || this.#snapshot.selecting) return
    if ('acceptsInput' in agent && !agent.acceptsInput) {
      this.#publish({error: agent.reason ?? 'This instance cannot accept input'})
      return
    }
    if (!this.#snapshot.instanceId) {
      if (!this.#saved.pending && !this.#saved.draft.text.trim() && !this.#saved.draft.attachments.length) return
      // Opening selects the same instance-owned draft path used by every other
      // entry point before any message identity is persisted or dispatched.
      this.#publish({selecting: true})
      await this.connect(true)
      if (this.#snapshot.instanceId && this.#snapshot.agentId === agent.id) await this.send()
      return
    }
    const signal = this.#lifetime.signal
    try {
      let pending = this.#saved.pending
      if (!pending) {
        const { text, attachments } = this.#saved.draft
        if (!text.trim() && !attachments.length) return
        const content: Json = attachments.length ? { parts: [...(text.trim() ? [{ text }] : []), ...attachments] } : text
        pending = { id: this.#identity(), content }
        this.#saved = { ...this.#saved, pending, draft: empty }
        this.#publish({ pending, draft: empty })
      }
      this.#publish({ sending: true, error: undefined })
      // Persist the original identity before sending; an acknowledgement may be lost.
      await this.#save()
      signal.throwIfAborted()
      if (!id) throw new Error('Opened conversation has no execution identity')
      signal.throwIfAborted()
      let execution = await this.#api.inspect(id, signal)
      const seen = new Set<string>()
      while (execution.outcome) {
        if (seen.has(id)) throw new Error('Conversation continuation did not advance')
        seen.add(id)
        id = await this.#api.resume(id, signal)
        signal.throwIfAborted()
        execution = await this.#api.inspect(id, signal)
      }
      if (id !== this.#snapshot.executionId) {
        this.#stream?.abort()
        // A stopped stream may already be visible before the terminal SSE page
        // arrives. Retain that recorded text before observing the continuation.
        this.#retainPreview()
        this.#saved = { ...this.#saved, executionId: id }
        await this.#save()
        signal.throwIfAborted()
        this.#cursor = 0
        this.#publish({ executionId: id, execution, preview: '' })
        this.#observe(id, signal)
      }
      await this.#api.send(id, pending, signal)
      signal.throwIfAborted()
      this.#saved = { ...this.#saved, pending: undefined }
      this.#publish({ pending: undefined })
      await this.#save()
      const instances = await this.#api.instances(signal)
      signal.throwIfAborted()
      this.#publish({ instances, instanceId: instances.find(item => item.executionId === id)?.id })
    } catch (error) {
      if (!signal.aborted) this.#publish({ error: errorText(error) })
    } finally { if (!signal.aborted) this.#publish({ sending: false }) }
  }

  async reset(): Promise<void> {
    const { generation, machineId, resettable, resetting } = this.#snapshot
    if (!resettable || resetting || generation === undefined) return
    this.#lifetime.abort()
    this.#stream?.abort()
    const lifetime = this.#lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)])
    this.#publish({ status: 'connecting', resetting: true, sending: false, error: undefined })
    try {
      try { await this.#api.reset(generation, signal) }
      catch (error) {
        // Reconcile a lost acknowledgement, but never retry the destructive POST.
        if (error instanceof ApiError && error.status < 500 && error.status !== 409) throw error
      }
      for (;;) {
        signal.throwIfAborted()
        let info: Awaited<ReturnType<Api['info']>> | undefined
        try { info = await this.#api.info(signal) } catch { signal.throwIfAborted() }
        if (info && info.machineId === machineId && info.generation > generation) break
        await pause(250, signal)
      }
      this.#saved = { draft: empty }
      await this.#writes.catch(() => {})
      const scope = this.#scope(machineId!)
      const keys = new Set([scope, ...(this.#snapshot.agents ?? []).map(agent => `${scope}/agents/${agent.id}`),
        ...(this.#snapshot.instances ?? []).map(instance => `${scope}/instances/${instance.id}`)])
      for (const key of keys) await this.#storage.write(key, JSON.stringify(this.#saved))
      await this.#storage.write(`${scope}/selected-agent`, '')
      this.#selected = undefined
      signal.throwIfAborted()
      await this.connect()
    } catch (error) {
      if (!lifetime.signal.aborted) this.#publish({ status: 'offline', error: `Reset could not be confirmed. Reconnect to check the machine: ${errorText(error)}` })
    } finally { this.#publish({ resetting: false }) }
  }

  async cancel(): Promise<void> {
    const id = this.#snapshot.executionId
    if (!id) return
    const signal = this.#lifetime.signal
    try {
      const execution = await this.#api.cancel(id, signal)
      signal.throwIfAborted()
      this.#publish({ execution })
    } catch (error) { if (!signal.aborted) this.#publish({ error: errorText(error) }) }
  }

  async #chain(execution: Execution, signal: AbortSignal): Promise<readonly Execution[]> {
    const chain = [execution], seen = new Set([execution.id])
    while (execution.previousExecutionId) {
      const id = execution.previousExecutionId
      if (seen.has(id)) throw new Error('Conversation history contains a cycle')
      seen.add(id)
      execution = await this.#api.inspect(id, signal)
      signal.throwIfAborted()
      chain.push(execution)
    }
    return chain.reverse()
  }

  async #history(execution: Execution, signal: AbortSignal): Promise<void> {
    for (const {id} of (await this.#chain(execution, signal)).slice(0, -1)) {
      this.#cursor = 0
      for (;;) {
        const page = await this.#api.read(id, this.#cursor, signal)
        signal.throwIfAborted()
        if (page.more && page.cursor <= this.#cursor) throw new Error('Conversation history did not advance')
        this.#apply(page,id,true)
        if (!page.more) break
      }
    }
    this.#cursor = 0
    this.#retainPreview()
  }

  #retainPreview(live=false): void {
    if (!this.#snapshot.preview || !this.#previewId) return
    if(live && this.#snapshot.previewSource)this.#livePresentations.add(this.#previewId)
    this.#publish({ messages: [...this.#snapshot.messages,
      { id: this.#previewId, role: 'assistant', content: this.#snapshot.preview,
        ...(this.#snapshot.previewSource?{source:this.#snapshot.previewSource}:{}) }], preview: '',previewSource:undefined })
    this.#previewId = undefined
    this.#previewSource=undefined
  }

  #apply(page: Page, executionId:string, previous = false, live = false): void {
    let messages = [...this.#snapshot.messages], preview = this.#snapshot.preview
    for (const record of page.records) {
      if (record.sequence <= this.#cursor) continue
      if (record.sequence !== this.#cursor + 1) throw new Error('Conversation output has a gap')
      if (record.direction === 'input') {
        messages.push({ id: record.id, role: 'user', content: record.content })
        if (this.#saved.pending?.id === record.id) {
          this.#saved = { ...this.#saved, pending: undefined }
          void this.#save().catch(error => this.#publish({ error: errorText(error) }))
        }
      } else if (record.kind === 'message' && record.source !== undefined && record.source.execution !== executionId) {
        // Words of a connected child, forwarded through this conversation's port.
        // Its completed lines join one running progress group; its streamed
        // fragments wait for their completion rather than typing as the assistant.
        const response = completed(record.content)
        if (response) {
          // A progress line is one line of an account: surrounding whitespace is not part of it.
          const line = typeof response.content === 'string' ? response.content.trim() : JSON.stringify(response.content)
          const last = messages.at(-1)
          // A line repeated verbatim, as a retried response restates its opening, is shown once.
          if (!line) { /* nothing to show */ }
          else if (last?.role === 'progress') { if (last.content.at(-1) !== line) messages[messages.length - 1] = { ...last, content: [...last.content, line] } }
          else messages.push({ id: record.id, role: 'progress', content: [line] })
        }
      } else if (record.kind === 'message') {
        const response = completed(record.content)
        let presentation = false
        try { presentation = Boolean(readPresentation(response ? response.content : record.content)) } catch { /* Invalid completed output remains visible data. */ }
        if (response || presentation) {
          const message = response ?? {id: record.id, content: record.content}
          const inline=typeof message.content==='string' && /(^|\n)```spec\r?\n/.test(message.content)
          messages.push({ id: message.id, role: 'assistant', content: message.content,...(inline?{source:{executionId,recordId:record.id}}:{}) })
          if (live && (presentation || inline)) this.#livePresentations.add(message.id)
          // A standalone presentation does not complete the in-flight text.
          // A completed model response still consolidates its own fragments,
          // including when that final response is a structured presentation.
          if (response) { preview = ''; this.#previewId = undefined;this.#previewSource=undefined }
        } else if (typeof record.content === 'string') {
          this.#previewId ??= record.id
          this.#previewSource ??= {executionId,recordId:record.id}
          preview += record.content
        }
      }
      this.#cursor = record.sequence
    }
    // Once the terminal history is complete, absence proves this message was
    // never accepted. Preserve it for the next send instead of trapping it.
    if (!previous && page.outcome && !page.more && this.#saved.pending && !this.#snapshot.sending) {
      const content = this.#saved.pending.content
      const parts = readContent(content)?.parts ?? [{ text: typeof content === 'string' ? content : JSON.stringify(content) }]
      const draft = this.#saved.draft
      this.#saved = { ...this.#saved, pending: undefined, draft: {
        text: [...parts.filter(part => 'text' in part).map(part => part.text), draft.text].filter(Boolean).join('\n'),
        attachments: [...parts.filter(part => !('text' in part)), ...draft.attachments],
      } }
      void this.#save().catch(error => this.#publish({ error: errorText(error) }))
    }
    this.#publish({ messages, preview, previewSource:/(^|\n)```spec\r?\n/.test(preview)?this.#previewSource:undefined, pending: this.#saved.pending, draft: this.#saved.draft })
    if (page.outcome && !page.more) this.#retainPreview(live)
  }

  #observe(id: string, lifetime: AbortSignal): void {
    this.#stream?.abort()
    const stream = this.#stream = new AbortController()
    const signal = AbortSignal.any([lifetime, stream.signal])
    void (async () => {
      let failures = 0, inspected = 0
      while (!signal.aborted) {
        try {
          let caughtUp = false
          for await (const page of this.#api.subscribe(id, this.#cursor, signal)) {
            signal.throwIfAborted()
            this.#apply(page,id,false,caughtUp)
            if (!page.more) caughtUp = true
            failures = 0
            this.#publish({ status: 'connected', ...(this.#snapshot.status !== 'connected' ? { error: undefined } : {}) })
            if (page.outcome || Date.now() - inspected > 1000 || page.records.some(r => r.direction === 'output' && completed(r.content))) {
              const execution = await this.#api.inspect(id, signal)
              signal.throwIfAborted()
              this.#publish({ execution })
              inspected = Date.now()
            }
            if (page.outcome && !page.more) return
          }
        } catch (error) {
          if (!await this.#retry(error, ++failures, signal)) return
          continue
        }
        if (!await this.#retry(undefined, ++failures, signal)) return
      }
    })().catch(error => { if (!signal.aborted) this.#publish({ status: 'offline', error: errorText(error) }) })
  }

  close(): void {
    this.#lifetime.abort(); this.#stream?.abort()
    this.#publish({ status: 'closed' })
  }
}
