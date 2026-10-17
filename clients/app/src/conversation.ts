import type {Storage} from '../../shared/storage.ts'
import { Api, ApiError, TransportError, type Agent, type ExecutionStatus, type HistoryPage, type Page, type ThreadView } from '../../shared/api.ts'
import type { Json } from '../../../machine/memory/value.ts'
import {readPresentation, type PresentedSurface} from '../../../machine/ui/content.ts'
import { isMediaPart, modality, readContent, type Part } from '../../../machine/ports/content.ts'
import {MediaType} from '../../../utils/media-type.ts'
import {readActivityReport, type ActivityReport} from '../../../machine/ports/report.ts'
import {readConversationActivity, type ConversationActivity} from '../../../machine/ports/activity.ts'
import {readConversationCommands, type ConversationCommand} from '../../../machine/ports/commands.ts'
import {readConversationConfigure, readConversationRestart, readConversationSettings, type ConversationConfigure, type ConversationRestart, type ConversationSettings} from '../../../machine/ports/settings.ts'
import {questionResponse} from './message-content.ts'
import {readClientState} from './client-storage.ts'
import {audioInvitation} from '../../shared/audio.ts'
import {immutable, type OutputSource} from '../../../server/protocol.ts'
import {ObservableState} from '../../shared/state.ts'
import {isObject} from '../../../utils/object.ts'
import {fencedCode} from '../../../utils/markdown.ts'
import {readNavigation, type Navigation} from '../../../machine/ui/navigation.ts'
import {isReference, type Reference} from '../../../machine/memory/reference.ts'
import {transcriptPage, concatTranscriptContent, type TranscriptPage, type TranscriptPosition} from './transcript.ts'
import {activityReportId} from './activity.ts'

// A draft is what its message will carry: the parts staged into it, quotes and
// attachments each saying where it came from when that is known, in the order
// they were staged, followed by the text the person types.
export type Draft = Readonly<{ text: string; parts: readonly Part[] }>

/** The content a draft is sent as: its parts, then its text. */
export function draftContent(draft: Draft): Json {
  const text = draft.text.trim()
  return draft.parts.length ? {parts: [...draft.parts, ...text ? [{text}] : []]} : text
}

/** A message read back as its draft: a trailing text part that says nothing
 * about where it came from is what the person typed; every other part was staged. */
export function draftOf(content: Json): Draft {
  const parts = typeof content === 'string' ? [{text: content}] : readContent(content)?.parts ?? [{text: JSON.stringify(content)}]
  const last = parts.at(-1)
  return last && 'text' in last && !last.metadata ? {text: last.text, parts: parts.slice(0, -1)} : {text: '', parts}
}

function readDraft(value: unknown): Draft | undefined {
  if (!isObject(value) || typeof value.text !== 'string' || !Array.isArray(value.parts)) return undefined
  try {return !value.parts.length || readContent({parts: value.parts as Json[]}) ? value as Draft : undefined} catch {return undefined}
}
type Pending = Readonly<{ id: string; content: Json; at?: number }>
export type ReadingAnchor = Readonly<{id: string; position: number; offset: number; transcript?: TranscriptPosition}>
type Saved = Readonly<{ generation?: number; executionId?: string | undefined; draft: Draft; pending?: Pending | undefined; anchor?: ReadingAnchor | null;
  navigated?: readonly string[]}>
// One step of the work between a message and its reply: words the work said
// about itself (its own or a connected child's), a report of an operation, or a
// question it asked the person, as an ACP permission request belongs to the
// tool call it gates. A question never splits the account it is part of.
export type ActivityEntry = Readonly<{id: string} & ({text: string} | {report: ActivityReport} | {question: PresentedSurface})>
// An activity message (AG-UI's role "activity") is the one account of that work:
// every step in the order it happened, never the assistant's answer.
// A message another thread sent here names its sender thread: it is not the person's.
// What the person submitted through an interface names its surface; what a
// conversation forwarded of the person's is theirs, and names that conversation.
// Work this conversation handed to a thread of its session, or to a session of
// another agent, stands where it was handed over; what that thread answers
// comes back as its answer, never as the person's message.
export type ThreadCard = Readonly<{thread: string; title: string; request: string}>
export type ThreadAnswer = Readonly<{thread: string; content: Json; status?: NonNullable<ExecutionStatus['outcome']>['status']}>
export type MessageView = Readonly<{id: string; at: number; position: number; provisional?: boolean; inert?: boolean; transcript?: TranscriptPosition}> & (Readonly<{role: 'user' | 'assistant'; content: Json; source?: OutputSource; sender?: string; surface?: string; forwarded?: string}>
  | Readonly<{role: 'activity'; content: readonly ActivityEntry[]}>
  | Readonly<{role: 'thread'; content: ThreadCard}>
  | Readonly<{role: 'answer'; content: ThreadAnswer}>
  | Readonly<{role: 'history'; content: Reference; notice?: string}>
  | Readonly<{role: 'navigation'; content: Navigation}>
  | Readonly<{role: 'scheduled'; content: Json}>)

// A presented input surface is a question of the work, whatever it asks.
function askedQuestion(content: Json): PresentedSurface | undefined {
  let presentation
  try {presentation = readPresentation(content)} catch {return undefined}
  const [item, ...rest] = presentation?.presentation ?? []
  return item && !rest.length && 'surface' in item && item.format === 'input' ? item : undefined
}

// A step joins the account it continues, or the one already holding its report
// replaces that snapshot in place; otherwise it starts the next account.
function recordActivity(messages: MessageView[], entry: ActivityEntry, start: Readonly<{id: string; at: number; position: number; inert?: boolean; transcript?: TranscriptPosition}>): void {
  for (const [index, message] of messages.entries()) if (message.role === 'activity' && message.content.some(item => item.id === entry.id)) {
    messages[index] = {...message, content: message.content.map(item => item.id === entry.id ? entry : item)}
    return
  }
  const last = messages.at(-1)
  if (last?.role !== 'activity') {messages.push({...start, role: 'activity', content: [entry]}); return}
  // A line repeated verbatim, as a retried response restates its opening, is shown once.
  const previous = last.content.at(-1)
  if ('text' in entry && previous && 'text' in previous && previous.text === entry.text) return
  messages[messages.length - 1] = {...last, content: [...last.content, entry]}
}
export type Snapshot = Readonly<{
  status: 'connecting' | 'connected' | 'offline' | 'closed'
  machineId?: string
  generation?: number
  agent?: Agent | ThreadView
  threadId?: string | undefined
  selecting?: boolean
  agentId?: string | undefined
  executionId?: string | undefined
  execution?: ExecutionStatus | undefined
  history?: Readonly<{start: number; end: number; total: number; partial?: boolean; frozen?: boolean}> | undefined
  loadingHistory?: boolean
  anchor?: ReadingAnchor | null | undefined
  messages: readonly MessageView[]
  commands?: readonly ConversationCommand[] | undefined
  settings?: ConversationSettings | undefined
  preview: string
  previewEntry?: Readonly<{id: string; at: number; position: number}> | undefined
  activity?: ConversationActivity['state'] | undefined
  previewSource?:OutputSource | undefined
  draft: Draft
  pending?: Pending | undefined
  sending: boolean
  // A local submission asks the feed to follow, even when React batches its acknowledgement.
  followRequest?: number
  error?: string | undefined
}>

export type ConversationContext = Readonly<{machineId: string; generation: number; agent: Agent;
  thread?: ThreadView; opened: boolean; startup: boolean}>

// A conversation works exactly while it owes the person something: a message
// being sent, or a running execution that has not said it waits or only
// prepares, including work another agent does for it. Opening a conversation
// may read its settings before any user turn exists; that is not work.
export function conversationWorking(state: Snapshot): boolean {
  return state.sending || state.execution?.status === 'running' && state.activity !== 'preparing' && state.activity !== 'waiting'
}

export const unsupportedText = 'This agent does not accept one of these attachment types.'
// Text and retained files, agent-readable references, are always accepted;
// media must be a kind the conversation's agent declared it accepts.
export function unsupportedAttachments(state: Snapshot, parts: readonly Part[]): boolean {
  const accepted = state.settings?.revision ? state.settings.attachments : undefined
  return !!accepted && parts.some(part => {
    if ('text' in part || 'file' in part || 'data' in part) return false
    const kind = modality(part)
    if ('raw' in part && kind !== 'image' && kind !== 'audio' && new MediaType(part.mediaType).textual && accepted.includes('text-file')) return false
    return !accepted.includes('url' in part ? 'link' : kind === 'image' || kind === 'audio' ? kind : 'file')
  })
}

// One rule decides whether a message can be sent now, whether the composer
// wrote it or it comments on a selection.
export function canSend(state: Snapshot, message: Draft): boolean {
  const agent = state.agent, recovery = state.settings?.recovery
  return !!state.machineId && state.status === 'connected' && !state.selecting && !!agent?.conversation && agent.available
    && !['new-conversation', 'restart-session', 'reconnect-session', 'blocked-session'].includes(recovery ?? '')
    && (!('acceptsInput' in agent) || agent.acceptsInput) && !unsupportedAttachments(state, message.parts)
    && !state.pending && !state.sending && (!!message.text.trim() || !!message.parts.length)
}

const empty: Draft = immutable({ text: '', parts: [] })
const errorText = (error: unknown) => error instanceof Error ? error.message : 'The machine could not be reached'
const retryable = (error: unknown) => error === undefined || error instanceof TypeError || error instanceof TransportError
  || error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)
  || error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500)
// A routed card: the thread this conversation's message went to, a thread of
// this session or another agent's session, whose ID is its primary thread's.
function threadCard(content: Json): ThreadCard | undefined {
  if (!isObject(content) || content.type !== 'message.routed' || typeof content.thread !== 'string' || !content.thread
    || typeof content.title !== 'string' || typeof content.request !== 'string') return undefined
  return {thread: content.thread, title: content.title, request: content.request}
}
const completed = (value: Json): { id: string; content: Json } | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('type' in value) || value.type !== 'response.completed' || !('response' in value)) return undefined
  const response = value.response
  if (!response || typeof response !== 'object' || Array.isArray(response) || !('id' in response) || typeof response.id !== 'string' || !Object.hasOwn(response, 'content')) return undefined
  return response as { id: string; content: Json }
}
// An answer another thread sent here: its output, or its end, delivered as
// input from that thread.
function threadAnswer(record: Page['records'][number]): ThreadAnswer | undefined {
  const content = record.content
  if (!record.source || !('thread' in record.source) || !isObject(content) || typeof content.thread !== 'string') return undefined
  if (content.type === 'thread.output' && Object.hasOwn(content, 'value')) {
    const value = content.value as Json
    return {thread: content.thread, content: completed(value)?.content ?? value}
  }
  if (content.type === 'thread.completed' && Object.hasOwn(content, 'value') && typeof content.status === 'string'
    && ['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(content.status))
    return {thread: content.thread, content: content.value as Json, status: content.status as NonNullable<ThreadAnswer['status']>}
}
const pause = (milliseconds: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted()
  const abort = () => { clearTimeout(timer); reject(signal.reason) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
  signal.addEventListener('abort', abort, { once: true })
})

export class Conversation extends ObservableState<Snapshot> {
  readonly #api: Api
  readonly #storage: Storage
  readonly #identity: () => string
  readonly #viewId: string
  #context: ConversationContext | undefined
  readonly #open: () => Promise<Conversation | undefined>
  #lifetime = new AbortController()
  #stream: AbortController | undefined
  #advancing: Promise<void> | undefined
  #key: string | undefined
  #saved: Saved = { draft: empty }
  #cursor = 0
  readonly #livePresentations = new Set<string>()
  #submittedHere: string | undefined
  readonly #openedPresentations = new Set<string>()
  #previewId: string | undefined
  #previewSource:OutputSource | undefined
  #previewPosition = 0
  #previewAt = 0
  #position = 0
  #bookmarkTimer: ReturnType<typeof setTimeout> | undefined
  #writes: Promise<void> = Promise.resolve()
  #messages: readonly MessageView[] = []
  readonly #transcripts = new Map<string, TranscriptPage>()

  constructor(api: Api, storage: Storage, identity: () => string, viewId: string,
    open: () => Promise<Conversation | undefined>) {
    super({ status: 'connecting', messages: [], preview: '', draft: empty, sending: false })
    this.#api = api; this.#storage = storage; this.#identity = identity; this.#viewId = viewId; this.#open = open
  }
  protected override publish(change: Partial<Snapshot>): void {
    if (change.messages) this.#messages = immutable(change.messages)
    const messages: MessageView[] = []
    for (const message of this.#messages) {
      if (message.role !== 'history') {messages.push(message); continue}
      const page = this.#transcripts.get(message.content.$ref)
      if (!page) {messages.push({...message, notice: 'Loading messages…'}); continue}
      // A bounded window never places later live turns immediately after an
      // earlier transcript page with an undisplayed gap between them.
      if (page.start > 0) messages.length = 0
      if (page.manifest.coverage !== 'complete') messages.push({...message,
        notice: page.manifest.reason ?? 'Some messages are unavailable from this connection.'})
      const grouped = new Map<string, number>()
      for (const entry of page.entries) {
        const start = {id: message.content.$ref + '/' + entry.ordinal, at: entry.at ? Date.parse(entry.at) || 0 : 0,
          position: message.position, inert: true, transcript: {reference: message.content.$ref, ordinal: entry.ordinal}}
        if (entry.role === 'activity') {
          if (entry.report) recordActivity(messages, {id: message.content.$ref + '/' + entry.report.id, report: entry.report}, start)
          continue
        }
        const key = entry.nativeId ? JSON.stringify([entry.role, entry.nativeId]) : undefined
        const index = key === undefined ? undefined : grouped.get(key), previous = index === undefined ? undefined : messages[index]
        if (previous && index !== undefined && (previous.role === 'assistant' || previous.role === 'user'))
          messages[index] = {...previous, content: concatTranscriptContent(previous.content, entry.content ?? entry.text)}
        else {
          if (key !== undefined) grouped.set(key, messages.length)
          messages.push({...start, ...(key === undefined ? {} : {id: message.content.$ref + '/' + key}), role: entry.role, content: entry.content ?? entry.text})
        }
      }
      if (page.end < page.manifest.entries) break
    }
    super.publish({...change, messages})
  }

  async #readTranscripts(signal: AbortSignal): Promise<void> {
    const references = new Set(this.#messages.filter(message => message.role === 'history').map(message => message.content.$ref))
    for (const reference of this.#transcripts.keys()) if (!references.has(reference)) this.#transcripts.delete(reference)
    for (const reference of references) if (!this.#transcripts.has(reference)) {
      const anchor = this.#saved.anchor?.transcript
      const ordinal = anchor?.reference === reference ? anchor.ordinal : undefined
      const page = await transcriptPage(this.#api, reference, signal, ordinal !== undefined && Number.isSafeInteger(ordinal) ? {around: ordinal} : {})
      signal.throwIfAborted()
      this.#transcripts.set(reference, page)
      this.publish({})
    }
  }
  #scope(machineId: string): string {
    const scope = machineId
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

  async claimNavigation(messageId: string, navigation: Navigation): Promise<boolean> {
    if (!this.#livePresentations.has(messageId) || navigation.trigger.thread !== this.state.threadId
      || this.#submittedHere !== navigation.trigger.message || this.#saved.navigated?.includes(navigation.call)) return false
    // Persist the claim before navigation; replay or a second observer cannot
    // turn a retained publication into another automatic workspace switch.
    this.#saved = {...this.#saved, navigated: [...this.#saved.navigated ?? [], navigation.call].slice(-128)}
    await this.#save()
    return true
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
    const read = text === null ? {draft: empty} : JSON.parse(text) as Saved
    // A draft that does not read as one is not restored; the pending input and
    // the reading position it was saved with still are.
    const saved = isObject(read) ? {...read, draft: readDraft(read.draft) ?? empty} : read
    if (!saved
      || saved.executionId !== undefined && typeof saved.executionId !== 'string'
      || saved.generation !== undefined && (!Number.isSafeInteger(saved.generation) || saved.generation < 0)
      || saved.pending !== undefined && (typeof saved.pending.id !== 'string' || !Object.hasOwn(saved.pending, 'content')))
      throw new Error('Saved conversation could not be read')
    if (saved.navigated !== undefined && (!Array.isArray(saved.navigated) || saved.navigated.length > 128 || saved.navigated.some(id => typeof id !== 'string' || id.length > 512))) throw new Error('Invalid saved presentation correlation')
    if (saved.anchor != null && (typeof saved.anchor.id !== 'string' || !Number.isSafeInteger(saved.anchor.position)
      || saved.anchor.position < 0 || !Number.isFinite(saved.anchor.offset))) throw new Error('Saved reading position could not be read')
    if (saved.anchor?.transcript && (!/^sha256:[a-f0-9]{64}$/.test(saved.anchor.transcript.reference)
      || !Number.isSafeInteger(saved.anchor.transcript.ordinal) || saved.anchor.transcript.ordinal < 0)) throw new Error('Saved transcript position could not be read')
    return immutable(saved)
  }

  async #current(saved: Saved, generation: number, signal: AbortSignal): Promise<boolean> {
    if (saved.generation !== undefined) return saved.generation === generation
    if (generation === 0) return true
    if (!saved.executionId) return false
    // Historical drafts without a generation can be adopted only when the
    // current machine still resolves their exact execution. IDs are opaque.
    try {await this.#api.status(saved.executionId, signal); return true}
    catch (error) {if (error instanceof ApiError && error.status === 404) return false; throw error}
  }

  async #belongs(executionId: string, threadId: string, signal: AbortSignal): Promise<boolean> {
    try { return (await this.#api.status(executionId, signal)).threadId === threadId }
    catch (error) { if (error instanceof ApiError && error.status === 404) return false; throw error }
  }

  // A draft belongs to its thread; before a session opens, to its agent's launcher.
  async #draft(scope: string, agent: Agent, thread: ThreadView | undefined, generation: number, signal: AbortSignal,
    opened: boolean, startup: boolean): Promise<{key: string; saved: Saved; transferred?: string}> {
    const launcher = `${scope}/agents/${agent.id}`, key = thread ? `${scope}/threads/${thread.id}` : launcher
    if (key === this.#key) return {key, saved: await this.#current(this.#saved, generation, signal) ? this.#saved : {draft: empty}}
    const text = await readClientState(this.#storage, key, this.#api.url)
    signal.throwIfAborted()
    if (text !== null) {
      const saved = this.#decode(text)
      if (!await this.#current(saved, generation, signal)) return {key, saved: {draft: empty}}
      if (thread && saved.executionId !== undefined && !await this.#belongs(saved.executionId, thread.id, signal))
        throw new Error('Saved conversation belongs to another thread; its draft and pending input were not changed')
      return {key, saved}
    }
    for (const source of thread ? [launcher, scope] : startup ? [scope] : []) {
      const original = source === this.#key ? JSON.stringify(this.#saved) : await readClientState(this.#storage, source, this.#api.url)
      signal.throwIfAborted()
      if (original === null) continue
      let saved = this.#decode(original)
      if (!await this.#current(saved, generation, signal)) continue
      const belongs = thread ? saved.executionId !== undefined ? await this.#belongs(saved.executionId, thread.id, signal)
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

  async connect(context = this.#context): Promise<void> {
    if (!context) throw new Error('Conversation has no verified destination')
    const retained = this.state.machineId === context.machineId && this.state.generation === context.generation
      && this.state.agentId === context.agent.id && this.state.threadId === context.thread?.id && !!this.state.history
    context = this.#context = immutable(context)
    clearTimeout(this.#bookmarkTimer)
    if (this.#bookmarkTimer !== undefined) void this.#save().catch(error => this.publish({error: errorText(error)}))
    this.#bookmarkTimer = undefined
    if (!retained) {this.#livePresentations.clear();this.#openedPresentations.clear();this.#transcripts.clear()}
    this.#lifetime.abort()
    this.#stream?.abort()
    this.#stream = undefined
    const lifetime = this.#lifetime = new AbortController()
    this.publish({ status: 'connecting', selecting: true, error: undefined })
    let failures = 0
    while (!lifetime.signal.aborted) try {
      await this.#writes.catch(() => {})
      lifetime.signal.throwIfAborted()
      const {machineId, generation, agent, thread, opened, startup} = context
      const scope = this.#scope(machineId), id = thread?.executionId ?? agent.executionId
      const held = await this.#draft(scope, agent, thread, generation, lifetime.signal, opened, startup)
      lifetime.signal.throwIfAborted()
      const saved = held.key === this.#key && await this.#current(this.#saved, generation, lifetime.signal) ? this.#saved : held.saved
      this.#key = held.key
      this.#saved = {...saved, generation, executionId: id}
      if (!retained) {this.#cursor = 0; this.#previewId = undefined; this.#previewSource = undefined}
      this.publish({machineId, generation, agent: thread ?? agent, threadId: thread?.id, agentId: agent.id, executionId: id,
        ...(!retained ? {execution: undefined, messages: [], commands: undefined, settings: undefined, activity: undefined, preview: '', previewEntry: undefined, previewSource:undefined, history: undefined} : {}), anchor: this.#saved.anchor,
        selecting: false, draft: this.#saved.draft, pending: this.#saved.pending, sending: false})
      await this.#save()
      lifetime.signal.throwIfAborted()
      if (held.transferred) await this.#write(held.transferred, JSON.stringify({draft: empty, generation}))
      lifetime.signal.throwIfAborted()
      if (id) {
        if (thread && retained && this.hasNewer) this.publish({execution:await this.#api.status(id,lifetime.signal)})
        else if (thread) await this.#history(lifetime.signal, retained ? {after:this.#position} : this.#saved.anchor ? {around: this.#saved.anchor.position} : {})
        else this.publish({execution: await this.#api.status(id, lifetime.signal)})
        lifetime.signal.throwIfAborted()
      }
      this.publish({status: 'connected'})
      if (id && !this.hasNewer) this.#observe(this.state.executionId!, lifetime.signal)
      return
    } catch (error) {
      if (!await this.#retry(error, ++failures, lifetime.signal)) return
    }
  }

  // The connection owner supplies fresh identity/availability observations.
  // Only this conversation decides how to preserve its current reading window.
  async update(thread: ThreadView): Promise<void> {
    while (this.#advancing) await this.#advancing
    const advancing = Promise.resolve().then(() => this.#update(thread))
    this.#advancing = advancing
    try {await advancing}
    finally {if (this.#advancing === advancing) this.#advancing = undefined}
  }

  async #update(thread: ThreadView): Promise<void> {
    if (!this.#context || thread.id !== this.state.threadId || this.state.status === 'closed') return
    if (this.state.agent && 'revision' in this.state.agent && thread.revision < this.state.agent.revision) return
    this.publish({agent: immutable(thread)})
    if (thread.executionId === this.state.executionId && this.state.execution) {
      // Thread refresh and Port output project the same Control execution.
      // Becoming idle need not emit a message, so a Port cursor alone cannot
      // keep execution status current. Without an outcome a thread runs or idles.
      this.publish({execution: {...this.state.execution,
        status: thread.outcome?.status ?? (thread.status === 'running' ? 'running' : 'idle'),
        outcome: thread.outcome, waitingInput: thread.waitingInput, ...(thread.closed ? {closed: true as const} : {})}})
    }
    if (thread.executionId === this.state.executionId || this.state.sending || this.state.selecting || this.state.loadingHistory) return
    this.#context = immutable({...this.#context, thread})
    if (!this.hasNewer) {
      // A continuation changes admission, not the conversation or its viewport.
      // Catch up the existing journal window without clearing mounted messages.
      this.#stream?.abort()
      const signal = this.#lifetime.signal
      await this.#history(signal, {after: this.#position})
      signal.throwIfAborted()
      this.#saved = {...this.#saved, executionId: this.state.executionId}
      if (!this.hasNewer) this.#observe(this.state.executionId!, signal)
      await this.#save()
    }
    else {
      const signal = this.#lifetime.signal, execution = await this.#api.status(thread.executionId, signal)
      signal.throwIfAborted()
      this.publish({execution, executionId: execution.id})
    }
  }

  refresh(): void {
    // A wake-up replaces only observation. An in-flight submission keeps its
    // lifetime and receipt identity, and the rendered chat keeps its cursor.
    if (this.state.status === 'closed'
      || this.state.status === 'offline' && this.state.error) return
    const id = this.state.executionId
    if (id && this.#stream && !this.hasNewer) this.#observe(id, this.#lifetime.signal)
  }

  async #retry(error: unknown, failures: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false
    if (!retryable(error)) {
      this.publish({ status: 'offline', error: errorText(error) })
      return false
    }
    this.publish({ status: failures < 5 ? 'connecting' : 'offline', error: undefined })
    await pause(Math.min(500 * 2 ** Math.min(failures - 1, 6), 30_000), signal).catch(() => {})
    return !signal.aborted
  }

  get hasOlder(): boolean {return !!this.state.history?.start || [...this.#transcripts.values()].some(page => page.start > 0)}
  get hasNewer(): boolean {const history = this.state.history; return !!history && (history.end < history.total || history.frozen === true)
    || [...this.#transcripts.values()].some(page => page.end < page.manifest.entries)}

  remember(anchor: ReadingAnchor | null): void {
    if (!this.#key || this.state.selecting || this.state.loadingHistory) return
    const previous = this.#saved.anchor
    if (previous === anchor || previous && anchor && previous.id === anchor.id && previous.position === anchor.position && previous.offset === anchor.offset
      && previous.transcript?.reference === anchor.transcript?.reference && previous.transcript?.ordinal === anchor.transcript?.ordinal) return
    const captured = immutable(anchor)
    this.#saved = {...this.#saved, anchor: captured}
    this.publish({anchor: captured})
    clearTimeout(this.#bookmarkTimer)
    this.#bookmarkTimer = setTimeout(() => {this.#bookmarkTimer = undefined; void this.#save().catch(error => this.publish({error: `Reading position not saved: ${errorText(error)}`}))}, 250)
  }

  async history(direction: 'older' | 'newer' | 'latest'): Promise<void> {
    const history = this.state.history
    if (!history || this.state.loadingHistory || this.state.selecting) return
    if (direction === 'older' && !this.hasOlder || direction === 'newer' && !this.hasNewer) return
    const signal = this.#lifetime.signal
    this.#stream?.abort(); this.#stream = undefined
    if (direction === 'latest') this.#saved = {...this.#saved, anchor: null}
    this.publish({loadingHistory: true, error: undefined})
    try {
      await this.#save()
      const imported = [...this.#transcripts].find(([, page]) => direction === 'older' ? page.start > 0 : direction === 'newer' && page.end < page.manifest.entries)
      if (imported) {
        const [reference, previous] = imported
        const page = await transcriptPage(this.#api, reference, signal, direction === 'older' ? {before: previous.start} : {after: previous.end})
        signal.throwIfAborted()
        this.#transcripts.set(reference, page); this.publish({})
        if (!this.hasNewer) this.#observe(this.state.executionId!, signal)
        return
      }
      if (direction === 'latest') this.#transcripts.clear()
      await this.#history(signal, direction === 'latest' ? {} : {around: direction === 'older' ? history.start : history.end})
      signal.throwIfAborted()
      if (!this.hasNewer) this.#observe(this.state.executionId!, signal)
    } catch (error) {if (!signal.aborted) this.publish({error: errorText(error)})}
    finally {if (!signal.aborted) this.publish({loadingHistory: false})}
  }

  async edit(draft: Draft): Promise<void> {
    if (this.state.selecting || this.state.status === 'closed') return
    const captured = immutable(draft)
    this.#saved = { ...this.#saved, draft: captured }
    this.publish({ draft: captured })
    try { await this.#save() } catch (error) { this.publish({ error: `Draft not saved: ${errorText(error)}` }) }
  }

  async retainAttachment(file: Blob, filename: string): Promise<Part> {
    const signal = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(300000)])
    const retained = await this.#api.retainFile(file, filename, signal)
    signal.throwIfAborted()
    return {file: retained.file, bytes: retained.bytes, mediaType: retained.mediaType, filename: retained.filename}
  }

  async configure(id: string, value: string | boolean): Promise<void> {
    const state = this.state, settings = state.settings
    if (!settings?.revision || state.pending || state.sending || !state.threadId || this.hasNewer) return
    const option = settings.options.find(option => option.id === id)
    if (!option || (option.type === 'boolean' ? typeof value !== 'boolean' : !option.choices.some(choice => choice.value === value))) return
    await this.#submit({type: 'conversation.configure', revision: settings.revision, id, value})
  }

  /** Adds parts after those the draft already holds: one way for whatever is
   * picked, dropped, pasted or selected into it. */
  async stage(parts: readonly Part[]): Promise<void> {
    const draft = this.#saved.draft
    await this.edit({...draft, parts: [...draft.parts, ...parts]})
  }
  async unstage(index: number): Promise<void> {
    const draft = this.#saved.draft
    await this.edit({...draft, parts: draft.parts.filter((_, at) => at !== index)})
  }

  // A message composed elsewhere, such as a comment on a selection, takes the
  // draft's path and leaves the draft as it is.
  async send(message?: Draft): Promise<void> {await this.#submit(undefined, message)}
  async restartSession(): Promise<void> {
    if (this.state.settings?.recovery !== 'restart-session' || this.state.pending) return
    await this.#submit({type:'conversation.restart'})
  }
  async reconnectSession(): Promise<void> {
    if (this.state.settings?.recovery !== 'reconnect-session' || this.state.pending) return
    await this.#submit({type: 'conversation.reconnect'})
  }

  async #submit(change?: ConversationConfigure | ConversationRestart, message?: Draft): Promise<void> {
    // An unsent pending input goes first; another message never replaces it.
    if (message && this.#saved.pending) return
    if (this.hasNewer) await this.history('latest')
    let id = this.state.executionId
    const agent = this.state.agent
    if (!agent?.conversation || !agent.available || this.state.status !== 'connected' || this.state.sending || this.state.selecting) return
    if (['new-conversation', 'blocked-session'].includes(this.state.settings?.recovery ?? '')) return
    if (['restart-session', 'reconnect-session'].includes(this.state.settings?.recovery ?? '') && !readConversationRestart(change ?? this.#saved.pending?.content)) return
    if ('acceptsInput' in agent && !agent.acceptsInput) {
      this.publish({error: agent.reason ?? 'This thread cannot accept input'})
      return
    }
    if (!this.state.threadId) {
      const sent = message ?? this.#saved.draft
      if (!this.#saved.pending && !sent.text.trim() && !sent.parts.length) return
      // Opening selects the same thread-owned draft path used by every other
      // entry point before any message identity is persisted or dispatched.
      this.publish({selecting: true})
      const opened = await this.#open()
      if (opened?.snapshot().threadId && opened.snapshot().agentId === this.state.agentId) await opened.send(message)
      return
    }
    const signal = this.#lifetime.signal
    try {
      let pending = this.#saved.pending
      if (!pending) {
        const sent = message ?? this.#saved.draft
        if (!change && !sent.text.trim() && !sent.parts.length) return
        const content: Json = change ?? draftContent(sent)
        pending = { id: this.#identity(), content, at: Date.now() }
        const draft = change || message ? this.#saved.draft : empty
        this.#saved = { ...this.#saved, pending, draft }
        if (!change) this.#submittedHere = pending.id
        this.publish({pending, draft, ...(this.state.settings ? {settings: {...this.state.settings, revision: null}} : {})})
      }
      this.#saved = {...this.#saved, anchor: null}
      this.publish({sending: true, error: undefined, anchor: null, followRequest: (this.state.followRequest ?? 0) + 1})
      // Persist the original identity before sending; an acknowledgement may be lost.
      await this.#save()
      signal.throwIfAborted()
      // Control finds the original input receipt across the whole thread
      // before deciding whether a genuinely new input needs continuation.
      const receipt = await this.#api.sendInput(this.state.threadId!, {id:pending.id,content:pending.content}, signal)
      signal.throwIfAborted()
      if (receipt.executionId !== id) {
        this.#stream?.abort()
        // A stopped stream may already be visible before the terminal SSE page
        // arrives. Retain that recorded text before observing the continuation.
        this.#retainPreview()
        // A receipt may refer to an earlier accepted input. Read the current
        // chain instead of moving the view back to that receipt's execution.
        await this.#history(signal, this.hasNewer ? {} : {after: this.#position})
        id = this.state.executionId
        if (!id) throw new Error('Opened conversation has no execution identity')
        this.#observe(id, signal)
      }
      this.#saved = { ...this.#saved, pending: undefined }
      // The input receipt can arrive before its stream projection. Move the
      // admitted input into the same keyed row atomically with clearing pending.
      const awaiting = receipt.executionId === this.state.executionId && receipt.sequence > this.#cursor
        && !this.state.messages.some(message=>message.id===pending.id)
        && !readConversationConfigure(pending.content) && !readConversationRestart(pending.content)
      this.publish({pending:undefined,...(awaiting ? {messages:[...this.#messages,{id:pending.id,at:pending.at ?? Date.now(),
        position:this.#position+receipt.sequence-this.#cursor,role:'user' as const,content:pending.content}]} : {})})
      await this.#save()
      const observed = await this.#api.status(id ?? receipt.executionId, signal)
      signal.throwIfAborted()
      this.publish({execution: observed})
    } catch (error) {
      if (!signal.aborted) this.publish({ error: errorText(error) })
    } finally { if (!signal.aborted) this.publish({ sending: false }) }
  }

  // Stop ends the thread's current turn; the thread stays open for the next message.
  async stop(): Promise<void> {
    const id = this.state.threadId
    if (!id) return
    const signal = this.#lifetime.signal
    try {
      const execution = await this.#api.interrupt(id, signal)
      signal.throwIfAborted()
      this.publish({execution})
    } catch (error) { if (!signal.aborted) this.publish({ error: errorText(error) }) }
  }

  async #history(signal: AbortSignal, options: {around?: number; after?: number}): Promise<void> {
    const id = this.state.threadId
    if (!id) return
    const pending = this.#saved.pending
    const first = await this.#api.history(id, signal, {...options, ...(pending ? {pending: pending.id} : {})})
    // A long disconnected gap still uses the existing bounded reading window.
    if (options.after !== undefined && first.end - first.start > 512)
      return this.#history(signal, this.#saved.anchor ? {around: this.#saved.anchor.position} : {})
    const records = [...first.records]
    let page = first
    while (page.more) {
      page = await this.#api.history(id, signal, {after: page.cursor, before: first.end})
      records.push(...page.records)
    }
    signal.throwIfAborted()
    // Loading is read-only. Publish the replacement in one synchronous turn,
    // after all transport pages exist, so typing and the old viewport stay usable.
    const append = options.after !== undefined
    const start = append ? this.state.history?.start ?? first.start : first.start
    if (!append) {
      this.#cursor = 0; this.#position = first.start
      this.#livePresentations.clear(); this.#openedPresentations.clear()
      this.#previewId = undefined; this.#previewSource = undefined
      this.publish({messages: [], commands: undefined, settings: undefined, activity: undefined, preview: '', previewEntry: undefined, previewSource: undefined})
    }
    let at = 0
    while (at < records.length) {
      const executionId = records[at]!.executionId, group: HistoryPage['records'][number][] = []
      while (at < records.length && records[at]!.executionId === executionId) group.push(records[at++]!)
      this.#cursor = group[0]!.sequence - 1
      const current = executionId === first.execution.id
      this.#apply({records: group, cursor: group.at(-1)!.sequence, more: false,
        outcome: current ? first.execution.outcome : null}, executionId, true)
      if (!current) this.#retainPreview()
    }
    this.#cursor = first.execution.portCursor
    this.#position = first.end
    // A receipt lookup spans the retained chain, independently of this window.
    if (pending && this.#saved.pending?.id === pending.id) {
      if (first.receipt) this.#saved = {...this.#saved, pending: undefined}
      else if (first.execution.outcome) this.#restorePending()
      await this.#save()
      signal.throwIfAborted()
    }
    this.publish({history: {start, end: first.end, total: first.total, partial: append ? this.state.history?.partial ?? false : first.partial}, execution: first.execution,
      executionId: first.execution.id, anchor: this.#saved.anchor, pending: this.#saved.pending, draft: this.#saved.draft})
    await this.#readTranscripts(signal)
  }

  #restorePending(): void {
    if (!this.#saved.pending) return
    const content = this.#saved.pending.content
    if (readConversationConfigure(content) || readConversationRestart(content)) {
      this.#saved = {...this.#saved, pending: undefined}
      this.publish({error: readConversationRestart(content)
        ? 'The session restart was not accepted. Review the connection before choosing again.'
        : 'The setting change was not accepted. Review the session settings before choosing again.'})
      return
    }
    // What was not delivered goes back before what the person has drafted since,
    // each part still saying where it came from.
    const draft = this.#saved.draft, restored = draftOf(content)
    this.#saved = {...this.#saved, pending: undefined, draft: {
      text: [restored.text, draft.text].filter(Boolean).join('\n'), parts: [...restored.parts, ...draft.parts]}}
  }

  #retainPreview(live=false): void {
    const message = this.#takePreview(this.state.preview)
    if (!message) return
    if (live && message.source) this.#livePresentations.add(message.id)
    this.publish({messages: [...this.#messages, message], preview: '', previewEntry: undefined, previewSource: undefined})
  }

  #takePreview(content: string) {
    if (!content || !this.#previewId) return
    const message = {id: this.#previewId, at: this.#previewAt, position: this.#previewPosition, role: 'assistant' as const, content,
      ...(fencedCode(content,'spec') && this.#previewSource ? {source: this.#previewSource} : {})}
    this.#previewId = undefined
    this.#previewSource = undefined
    return message
  }

  #apply(page: Page, executionId:string, previous = false, live = false): void {
    let messages = [...this.#messages], preview = this.state.preview, commands = this.state.commands, settings = this.state.settings, activity = this.state.activity
    for (const record of page.records) {
      if (record.sequence <= this.#cursor) continue
      if (record.sequence !== this.#cursor + 1) throw new Error('Conversation output has a gap')
      const position = this.#position++
      const sourceExecution = record.source && 'execution' in record.source ? record.source.execution : undefined
      const response = record.kind === 'message' ? completed(record.content) : undefined
      let presentation = false
      try { presentation = record.kind === 'message' && Boolean(readPresentation(response ? response.content : record.content)) } catch { /* Invalid completed output remains visible data. */ }
      let attachments=typeof response?.content==='string' && !!fencedCode(response.content,'attachments')
      try{attachments ||= record.kind==='message' && !!readContent(response?response.content:record.content)?.parts.some(isMediaPart)}catch{}
      const declared = record.kind === 'message' && isObject(record.content) && record.content.type === 'ui.presentation'
      const inline = declared || typeof response?.content === 'string' && !!fencedCode(response.content,'spec')
      const audio = record.kind === 'message' && audioInvitation(record.content)
      const report = record.kind === 'message' && record.direction === 'output' && readActivityReport(record.content)
      const question = record.kind === 'message' && record.direction === 'output' && !response ? askedQuestion(record.content) : undefined
      const navigation = record.kind === 'message' && record.direction === 'output' && readNavigation(record.content)
      const card = record.kind === 'message' && record.direction === 'output' && (!record.source || sourceExecution === executionId) ? threadCard(record.content) : undefined
      const transcript = record.kind === 'message' && record.direction === 'output' && isObject(record.content) && record.content.type === 'conversation.history'
        && isReference(record.content.transcript as Json) ? record.content.transcript as Reference : undefined
      const offered = record.kind === 'message' && record.direction === 'output'
        && (!record.source || sourceExecution === executionId) && readConversationCommands(record.content)
      const configured = record.kind === 'message' && record.direction === 'output'
        && (!record.source || sourceExecution === executionId) && readConversationSettings(record.content)
      const intent = record.direction === 'output'
        && (!record.source || sourceExecution === executionId) && readConversationActivity(record.content)
      const interrupted = record.direction === 'output' && (!record.source || sourceExecution === executionId)
        && isObject(record.content) && record.content.type === 'response.interrupted'
      if (record.direction === 'input') {
        if (settings) settings = {...settings, revision: null}
        const answer = threadAnswer(record)
        if (!readConversationConfigure(record.content) && !readConversationRestart(record.content) && !questionResponse(record.content)) {
          // Another thread's message, or outside content an endpoint admitted, is not the person's.
          const forwarded = record.source && 'forwarded' in record.source ? record.source.thread : undefined
          const sender = forwarded ? undefined : record.source && 'thread' in record.source && record.source.thread !== this.state.threadId ? record.source.thread
            : record.source && 'endpoint' in record.source ? record.source.endpoint : undefined
          const surface = !sender && record.source && 'surface' in record.source ? record.source.surface : undefined
          const message: MessageView = answer ? {id: record.id, at: record.at, position, role: 'answer', content: answer}
            : {id:record.id,at:record.at,position,role:record.source && 'schedule' in record.source ? 'scheduled' : 'user',content:record.content,
              ...(sender ? {sender} : {}), ...(surface ? {surface} : {}), ...(forwarded ? {forwarded} : {})}
          const index=messages.findIndex(message=>message.id===record.id)
          if(index<0)messages.push(message);else messages[index]=message
          // A delivered message starts the conversation's next turn: the previous
          // turn's waiting no longer describes it until the conversation reports again.
          activity = undefined
        }
        if (this.#saved.pending?.id === record.id) {
          this.#saved = { ...this.#saved, pending: undefined }
          void this.#save().catch(error => this.publish({ error: errorText(error) }))
        }
      } else if (card) {
        messages.push({id: record.id, at: record.at, position, role: 'thread', content: card})
      } else if (transcript) {
        if (!messages.some(message => message.role === 'history' && message.content.$ref === transcript.$ref)) messages.push({id: record.id, at: record.at, position, role: 'history', content: transcript})
      } else if (navigation) {
        messages.push({id: record.id, at: record.at, position, role: 'navigation', content: navigation})
        if (live) this.#livePresentations.add(record.id)
      } else if (offered) {
        commands = offered
      } else if (configured) {
        // Invalidating authority does not erase the last observed controls.
        // Keep their values visible and disabled until a new revision arrives.
        settings = configured.revision === null && !configured.options.length && !configured.recovery && settings
          ? {...configured, options: settings.options, attachments: settings.attachments} : configured
      } else if (intent) {
        activity = intent.state
      } else if (interrupted) {
        const message = this.#takePreview(preview)
        if (message) messages.push(message)
        preview = ''
      } else if (report) {
        recordActivity(messages, {id: activityReportId(executionId, sourceExecution ?? executionId, report.id), report}, {id: record.id, at: record.at, position})
      } else if (question) {
        recordActivity(messages, {id: record.id, question}, {id: record.id, at: record.at, position})
      } else if (audio) {
        messages.push({id: record.id, at: record.at, position, role: 'assistant', content: record.content, source: {executionId, recordId: record.id}})
      } else if (record.kind === 'progress' || record.kind === 'message' && record.source !== undefined && sourceExecution !== executionId && !presentation && !inline && !attachments) {
        // A routine's words about its work beside its Tool calls, or the words of
        // a connected child forwarded through this port, are steps of the work; a
        // child's streamed fragments wait for their completion.
        const content = record.kind === 'progress' ? record.content : response?.content
        // A step is one line of the account: surrounding whitespace is not part of it.
        const text = typeof content === 'string' ? content.trim() : response ? JSON.stringify(content) : ''
        if (text) recordActivity(messages, {id: record.id, text}, {id: record.id, at: record.at, position})
      } else if (record.kind === 'message') {
        if (response || presentation || declared || attachments) {
          const message = response ?? {id: record.id, content: record.content}
          const streamed = response ? this.#takePreview(preview) : undefined
          messages.push({ id: streamed?.id ?? message.id, at: streamed?.at ?? record.at, position: streamed?.position ?? position,
            role: 'assistant', content: message.content,...(inline?{source:{executionId,recordId:record.id}}:{}) })
          if (live && (presentation || inline)) this.#livePresentations.add(streamed?.id ?? message.id)
          // A standalone presentation does not complete the in-flight text.
          // A completed model response still consolidates its own fragments,
          // including when that final response is a structured presentation.
          if (response) { preview = ''; this.#previewId = undefined;this.#previewSource=undefined }
        } else if (typeof record.content === 'string') {
          if (!this.#previewId) {this.#previewPosition = position; this.#previewAt = record.at}
          this.#previewId ??= record.id
          this.#previewSource ??= {executionId,recordId:record.id}
          preview += record.content
        }
      }
      this.#cursor = record.sequence
    }
    // Once the terminal history is complete, absence proves this message was
    // never accepted. Preserve it for the next send instead of trapping it.
    if (!previous && page.outcome && !page.more && this.#saved.pending && !this.state.sending) {
      this.#restorePending()
      void this.#save().catch(error => this.publish({ error: errorText(error) }))
    }
    this.publish({ messages, commands, settings, activity, preview,
      previewEntry: preview && this.#previewId ? {id: this.#previewId, at: this.#previewAt, position: this.#previewPosition} : undefined,
      previewSource:fencedCode(preview,'spec')?this.#previewSource:undefined, pending: this.#saved.pending, draft: this.#saved.draft })
    if (page.outcome && !page.more) this.#retainPreview(live)
    if (!previous && this.state.history) {
      let start = this.state.history.start
      let partial = this.state.history.partial
      const held = this.#messages
      if (held.length > 240 && !this.#saved.anchor) {
        const boundary = held.findIndex((message, index) => index >= held.length - 180 && message.role === 'user')
        const first = boundary > 0 ? boundary : held.length - 180
        start = held[first]!.position; partial = held[first]!.role !== 'user'
        const messages = held.slice(first), ids = new Set(messages.map(message => message.id))
        for (const id of this.#livePresentations) if (!ids.has(id)) {
          this.#livePresentations.delete(id)
          for (const key of this.#openedPresentations) if (key.startsWith(id + '/')) this.#openedPresentations.delete(key)
        }
        this.publish({messages})
      }
      this.publish({history: {start, end: this.#position, total: this.#position, ...(partial ? {partial} : {})}})
      if (held.length > 240 && this.#saved.anchor) {
        this.#stream?.abort(); this.#stream = undefined
        // Stop observing into a reading window; the latest destination catches
        // up from History instead of allowing an unbounded background array.
        this.publish({history: {start, end: this.#position, total: this.#position, frozen: true}})
      }
    }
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
            await this.#readTranscripts(signal)
            if (!page.more) caughtUp = true
            failures = 0
            this.publish({ status: 'connected', ...(this.state.status !== 'connected' ? { error: undefined } : {}) })
            // An accepted input or a completed answer changes whether the conversation works.
            if (page.outcome || Date.now() - inspected > 1000 || page.records.some(r => r.direction === 'input' || completed(r.content))) {
              const execution = await this.#api.status(id, signal)
              signal.throwIfAborted()
              this.publish({ execution })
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
    })().catch(error => { if (!signal.aborted) this.publish({ status: 'offline', error: errorText(error) }) })
  }

  flush(): Promise<void> { return this.#writes }

  close(): void {
    clearTimeout(this.#bookmarkTimer)
    if (this.#bookmarkTimer !== undefined) void this.#save().catch(() => {})
    this.#bookmarkTimer = undefined
    this.#lifetime.abort(); this.#stream?.abort()
    this.publish({ status: 'closed' })
  }
}
