import { parseJson } from "../../../utils/parse-json.cjs"
import type { TextStorage } from "./text-storage.ts"
import type { DockContent, DraftAttachment } from "./presentation-types.ts"
import type { Feed } from "./feed-store.ts"
import type { StatePage, WireBrowser, WireRecording, WireSession } from "../../../server/wire.ts"

/** Disposable view state survives closing a pane, but never a machine reset. */
export type ConversationSnapshot = Readonly<{
  state: StatePage; feed?: Feed
  browsers: readonly WireBrowser[]; recordings: readonly WireRecording[]; sessions: readonly WireSession[]
}>
export type ConversationPresentation = { snapshot?: ConversationSnapshot; expanded: Set<string>; anchor?: Exclude<ScrollPosition, null> }

export type Draft = Readonly<{ text: string; attachments: readonly DraftAttachment[] }>
export type Outgoing = Readonly<{ id: string; time: string; draft: Draft; status: "queued" | "sending" | "failed" | "accepted"; receipt?: string }>
export type ScrollPosition = Readonly<{ entry: string; offset: number }> | null
type Saved = Readonly<{ version: 1; generation: string; draft: Draft; outbox: readonly Outgoing[]; dock: DockContent; scroll: Readonly<Record<string, ScrollPosition>> }>
type Snapshot = Saved & Readonly<{ ready: boolean; locked: boolean; error?: string | undefined }>
const emptyDraft: Draft = Object.freeze({ text: "", attachments: [] })
const empty = (generation: string): Saved => ({ version: 1, generation, draft: emptyDraft, outbox: [], dock: { kind: "info", server: "" }, scroll: {} })
export const UNREADY_PRESENTATION: Snapshot = Object.freeze({ ...empty(""), ready: false, locked: true })

function decode(text: string | null, generation: string): Saved {
  if (text === null) return empty(generation)
  const value = parseJson(text) as Saved
  if (value?.version !== 1) throw new Error("Unsupported workspace presentation")
  if (value.generation !== generation) return empty(generation)
  const draft = value.draft
  if (!draft || typeof draft.text !== "string" || !Array.isArray(draft.attachments)
    || draft.attachments.some(file => !file || typeof file.name !== "string" || typeof file.mediaType !== "string" || typeof file.data !== "string")) throw new Error("Invalid saved draft")
  const outbox = value.outbox ?? []
  if (!Array.isArray(outbox) || outbox.length > 64 || outbox.some(message => !message || typeof message.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(message.id)
    || typeof message.time !== "string" || !Number.isFinite(Date.parse(message.time)) || !["queued", "sending", "failed", "accepted"].includes(message.status)
    || typeof message.draft?.text !== "string" || !Array.isArray(message.draft.attachments)
    || message.draft.attachments.some((file: DraftAttachment) => !file || typeof file.name !== "string" || typeof file.mediaType !== "string" || typeof file.data !== "string")
    || (message.receipt !== undefined && typeof message.receipt !== "string"))) throw new Error("Invalid saved outgoing messages")
  // Viewer corruption must not discard an otherwise valid unsent draft.
  const dock = value.dock
  const validDock = dock && (["info", "screens", "browser"].includes(dock.kind)
    || (dock.kind === "session" && typeof dock.sessid === "string")
    || (dock.kind === "screen" && typeof dock.address === "string")
    || (dock.kind === "media" && Array.isArray(dock.entries) && Number.isInteger(dock.index) && dock.index >= 0 && dock.index < dock.entries.length
      && dock.entries.every(entry => entry && typeof entry.address === "string" && typeof entry.mediaType === "string")))
  const scroll: Record<string, ScrollPosition> = {}
  for (const [key, position] of Object.entries(value.scroll ?? {}).slice(-32)) {
    if (position === null || (position && typeof position.entry === "string" && Number.isFinite(position.offset))) scroll[key] = position
  }
  return { version: 1, generation, draft, outbox: outbox.map(message => message.status === "sending" ? { ...message, status: "failed" } : message), dock: validDock ? dock : { kind: "info", server: "" }, scroll }
}

/** One owner for unsent content and view selection; neither is machine input. */
export class WorkspacePresentation {
  readonly #conversations = new Map<string, ConversationPresentation>()
  readonly #prose = new Map<string, Readonly<{ width: number; height: number }>>()
  readonly #storage: TextStorage | undefined
  readonly #listeners = new Set<() => void>()
  #state: Snapshot
  #revision = 0
  #saved = -1
  #write: Promise<void> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #operations = 0
  #loading: Promise<void> | undefined
  #closed = false

  constructor(storage: TextStorage | undefined, generation: string) {
    this.#storage = storage
    this.#state = { ...empty(generation), ready: false, locked: false }
  }
  snapshot = (): Snapshot => this.#state
  subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  #publish(value: Partial<Snapshot>): void {
    this.#state = { ...this.#state, ...value }
    for (const listener of this.#listeners) listener()
  }
  async load(): Promise<void> {
    this.#closed = false
    if (this.#state.ready) return
    if (this.#loading) return this.#loading
    this.#loading = (async () => {
      try {
        const text = await this.#storage?.read() ?? null
        if (this.#closed) return
        this.#publish({ ...decode(text, this.#state.generation), ready: true, error: undefined })
        await this.flush().catch(() => {})
      } catch { this.#publish({ error: "Your saved workspace could not be opened. Please try again." }) }
    })().finally(() => { this.#loading = undefined })
    return this.#loading
  }
  reset(generation: string): void {
    if (generation === this.#state.generation) return
    this.#revision++
    this.#conversations.clear()
    this.#prose.clear()
    this.#publish({ ...empty(generation), locked: false })
    if (this.#state.ready) void this.flush().catch(() => {})
  }
  conversation(key: string): ConversationPresentation {
    const view = this.#conversations.get(key) ?? { expanded: new Set<string>() }
    this.#conversations.delete(key)
    this.#conversations.set(key, view)
    if (this.#conversations.size > 32) this.#conversations.delete(this.#conversations.keys().next().value!)
    return view
  }
  proseSize(key: string, value?: Readonly<{ width: number; height: number }>): Readonly<{ width: number; height: number }> | undefined {
    if (value !== undefined) {
      this.#prose.delete(key)
      this.#prose.set(key, value)
      if (this.#prose.size > 128) this.#prose.delete(this.#prose.keys().next().value!)
    }
    return this.#prose.get(key)
  }
  #change(value: Partial<Saved>): void {
    if (this.#closed || !this.#state.ready || this.#state.locked) return
    this.#revision++
    this.#publish(value)
    this.#timer ??= setTimeout(() => { this.#timer = undefined; void this.flush().catch(() => {}) }, 300)
  }
  draft(value: Draft): void { this.#change({ draft: value }) }
  enqueue(id: string, time: string): boolean {
    const { draft, outbox, ready, locked } = this.#state
    if (this.#closed || !ready || locked || outbox.length >= 64 || (!draft.text.trim() && !draft.attachments.length)) return false
    this.#change({ draft: emptyDraft, outbox: [...outbox, { id, time, draft: { ...draft, text: draft.text.trim() }, status: "queued" }] })
    return true
  }
  outgoing(id: string, update: Pick<Outgoing, "status" | "receipt"> | undefined): void {
    this.#change({ outbox: this.#state.outbox.flatMap(message => message.id !== id ? [message] : update === undefined ? [] : [{ ...message, ...update }]) })
  }
  acknowledge(ids: ReadonlySet<string>): void {
    if (this.#state.outbox.some(message => ids.has(message.id))) this.#change({ outbox: this.#state.outbox.filter(message => !ids.has(message.id)) })
  }
  dock(value: DockContent): void {
    // Transport origins are transient, especially the Desktop loopback port.
    const held = value.kind === "media" ? { ...value, entries: value.entries.map(entry => ({ ...entry, uri: "" })) }
      : "server" in value ? { ...value, server: "" } : value
    this.#change({ dock: held })
  }
  scroll(session: string, position: ScrollPosition): void {
    const previous = this.#state.scroll[session]
    if (previous === position || (previous && position && previous.entry === position.entry && previous.offset === position.offset)) return
    const held = { ...this.#state.scroll }
    delete held[session]
    this.#change({ scroll: Object.fromEntries([...Object.entries(held), [session, position]].slice(-32)) })
  }
  /** Pending file picks and send acknowledgements cannot straddle a restart. */
  begin(): (() => void) | undefined {
    if (this.#closed || !this.#state.ready || this.#state.locked) return
    this.#operations++
    let ended = false
    return () => { if (!ended) { ended = true; this.#operations-- } }
  }
  async prepare(): Promise<{ ready: boolean; reason?: string }> {
    if (!this.#storage) return { ready: false, reason: "This connection does not support restoring your workspace after an update." }
    if (!this.#state.ready || this.#operations) return { ready: false, reason: "Waiting for your workspace to finish saving." }
    this.#publish({ locked: true })
    try { await this.flush(); return { ready: true } }
    catch { this.release(); return { ready: false, reason: "Your draft could not be saved. Free some device storage and try again." } }
  }
  release(): void { this.#publish({ locked: false }) }
  async flush(): Promise<void> {
    clearTimeout(this.#timer); this.#timer = undefined
    if (!this.#state.ready) throw new Error("Workspace presentation is not ready")
    if (this.#write) return this.#write
    this.#write = (async () => {
      while (this.#saved !== this.#revision) {
        const revision = this.#revision
        const { version, generation, draft, outbox, dock, scroll } = this.#state
        if (this.#storage) await this.#storage.write(JSON.stringify({ version, generation, draft, outbox, dock, scroll }))
        this.#saved = revision
      }
      this.#publish({ error: undefined })
    })().catch(error => { this.#publish({ error: "Your draft could not be saved on this device. Keep Berry open and try again." }); throw error })
      .finally(() => { this.#write = undefined })
    return this.#write
  }
  close(): void { this.#closed = true; clearTimeout(this.#timer); if (this.#state.ready) void this.flush().catch(() => {}) }
}

export function resolveDock(content: DockContent, server: string, source: (address: string) => string): DockContent {
  if (content.kind === "media") return { ...content, entries: content.entries.map(entry => ({ ...entry, uri: source(entry.address) })) }
  return "server" in content ? { ...content, server } : content
}
