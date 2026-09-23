import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, isJsonObject, jsonText, type Json } from "../utils/json.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { World } from "../world/world.ts"
import { classify, noul } from "./classification.ts"
import { routineOf } from "./execution.ts"
import { passagesJson, segment, timeline, type Episode, type Passage, type Timed } from "./reflection-evidence.ts"
import type { Reflection } from "./reflection.ts"

const VIA = "host:reflection-observer"
/** Reviews of one batch before its episodes stop asking for one. The count is graph data, so neither a restart nor a
 * parked activation grants a poisoned batch a new round. */
const ATTEMPTS = 3
/** A response of the assistant is context for what the person said; a review reads its gist. */
const RESPONSE_CHARACTERS = 1500

/** When reflection runs and what it may cost. Nothing here waits on a host: every rule reads the record and the
 * machine's clock, so a hosted, desktop or self-hosted machine reflects alike; the host only decides when the
 * process is awake to do it, and what came due while it slept is done when it wakes. */
export type ReflectionPolicy = Readonly<{
  /** An episode of a conversation closes after this much quiet, or when its call ends. */
  quietMs: number
  /** A weak episode waits this long for a salient one to be reviewed with, then expires unreviewed. */
  captureMs: number
  /** At most `daily` reviews in any window of `windowMs`: the bound on what reflection costs a machine. */
  windowMs: number
  daily: number
  /** An episode scoring at least this is reviewed at once, with the weak ones still waiting. */
  salient: number
  /** Weak episodes are reviewed together once their scores add up to this. */
  sum: number
  /** Passages and characters one review reads. */
  passages: number
  characters: number
}>

export const REFLECTION_POLICY: ReflectionPolicy = Object.freeze({
  quietMs: 10 * 60_000, captureMs: 24 * 3_600_000, windowMs: 24 * 3_600_000, daily: 6, salient: 0.7, sum: 1.5, passages: 24, characters: 32_000,
})

type Pending = Readonly<{ conversation: string; end: string; score: number; at: number }>
/** The unit of review, published before its first generation and resumed whole after a restart: a batch recomputed
 * from the live graph would differ by any later reply, miss the standing execution and leave it running unowned. */
type Batch = Readonly<{ covers: Readonly<Record<string, string>>; done: readonly string[]; passages: string; attempts: number }>
type Conversation = Readonly<{ id: string; sessid: Address; head: Address; kind: "chat" | "voice"; ended: boolean }>
type Work =
  | Readonly<{ kind: "resume"; batch: Batch; passages: readonly Passage[] }>
  | Readonly<{ kind: "assess"; conversation: Conversation; episode: Episode }>
  | Readonly<{ kind: "expire"; expired: readonly Pending[] }>
  | Readonly<{ kind: "review"; batch: Batch; passages: readonly Passage[] }>
type Fields = Partial<Readonly<{ cursors: Json; assessed: Json; pending: readonly Pending[]; reviews: readonly number[]; status: string; batch: Batch | null; receipt: string; reason: string }>>

const strings = (value: Json | undefined): Readonly<Record<string, string>> =>
  isJsonObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {}
const pendingOf = (value: Json | undefined): readonly Pending[] => Array.isArray(value) ? value.flatMap(item => isJsonObject(item)
  && typeof item.conversation === "string" && typeof item.end === "string" && typeof item.score === "number" && typeof item.at === "number"
  ? [{ conversation: item.conversation, end: item.end, score: item.score, at: item.at }] : []) : []
const reviewsOf = (value: Json | undefined): readonly number[] => Array.isArray(value) ? value.filter((at): at is number => typeof at === "number") : []
const batchOf = (value: Json | undefined): Batch | undefined => {
  if (!isJsonObject(value) || typeof value.passages !== "string" || typeof value.attempts !== "number" || !Array.isArray(value.done)) return undefined
  return { covers: strings(value.covers), done: value.done.filter((end): end is string => typeof end === "string"), passages: value.passages, attempts: value.attempts }
}

/** Reflection on-action: nothing is reviewed while a conversation goes on. An episode closes after quiet or when its
 * call ends; one cheap classification tags it; a salient episode, or weak ones that add up, are reviewed together in
 * one bounded batch, at most `daily` times a window. Durable cursors and pending tags make it graph data, never a
 * second queue or a clock poll. */
export class ReflectionObserver {
  readonly #records: RecordedValues
  readonly #abort = new AbortController()
  /** Timelines by conversation head and cursor; a wake that changed no conversation rescans nothing. */
  readonly #timelines = new Map<string, Readonly<{ key: string; passages: readonly Timed[]; whole: boolean }>>()
  /** A session's routine is fixed at its origin; each wake otherwise read every origin the machine ever held. */
  readonly #kinds = new Map<string, "chat" | "voice" | null>()
  /** Conversations with evidence not yet assessed or acknowledged. Live ones are listed on every wake; an ended one
   * stays here, read by identity, until its evidence is settled. The whole record is listed once per process. */
  readonly #tracked = new Map<string, Address>()
  #listedEnded = false
  #unsubscribe: (() => void) | undefined
  #running: Promise<void> | undefined
  /** A failed batch or step waits for this timer; it keeps the machine awake while it stands. */
  #retry: ReturnType<typeof setTimeout> | undefined
  #due = false
  /** The next instant something comes due without an event: a quiet episode closing, a window reopening. It keeps
   * nothing awake; a machine that sleeps through it does the work when it wakes. */
  #check: ReturnType<typeof setTimeout> | undefined
  readonly memory: Memory
  readonly world: () => World
  readonly reflection: Reflection
  readonly accepts: (target: Address) => "chat" | "voice" | undefined
  readonly classifier: Address | undefined
  readonly logger: Logger | undefined
  readonly policy: ReflectionPolicy
  readonly now: () => number
  readonly timeoutMs: number
  readonly retryMs: number
  constructor(
    memory: Memory,
    world: () => World,
    reflection: Reflection,
    accepts: (target: Address) => "chat" | "voice" | undefined,
    classifier: Address | undefined,
    options: Readonly<{ logger?: Logger; policy?: ReflectionPolicy; now?: () => number; timeoutMs?: number; retryMs?: number }> = {},
  ) {
    const policy = options.policy ?? REFLECTION_POLICY
    for (const bound of [policy.quietMs, policy.captureMs, policy.windowMs]) if (!Number.isSafeInteger(bound) || bound < 1 || bound > 2_147_483_647) throw new Error("reflection spans must fit positive timer bounds")
    if (!Number.isSafeInteger(policy.daily) || policy.daily < 1) throw new Error("reflection needs a positive daily review bound")
    if (!(policy.salient > 0 && policy.salient <= 1 && policy.sum > 0)) throw new Error("reflection thresholds must be positive, the salient one at most 1")
    if (!Number.isSafeInteger(policy.passages) || policy.passages < 1 || policy.passages > 32 || !Number.isSafeInteger(policy.characters) || policy.characters < 1000) throw new Error("a review reads 1–32 passages and at least 1000 characters")
    const retryMs = options.retryMs ?? 30_000
    if (!Number.isSafeInteger(retryMs) || retryMs < 1 || retryMs * ATTEMPTS > 2_147_483_647) throw new Error("reflection retry delay and its backoff must fit positive timer bounds")
    this.memory = memory
    this.world = world
    this.reflection = reflection
    this.accepts = accepts
    this.classifier = classifier
    this.logger = options.logger
    this.policy = policy
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? 8000
    this.retryMs = retryMs
    this.#records = new RecordedValues(memory, VIA)
  }
  get busy(): boolean { return this.#running !== undefined || this.#retry !== undefined }
  start(): void {
    if (this.classifier === undefined || this.#unsubscribe !== undefined || this.#abort.signal.aborted) return
    this.#unsubscribe = this.world().subscribe(() => this.#wake())
    this.#wake()
  }
  async close(): Promise<void> {
    this.#unsubscribe?.()
    clearTimeout(this.#retry); this.#retry = undefined
    clearTimeout(this.#check); this.#check = undefined
    this.#abort.abort(new Error("reflection observer closed"))
    await this.#running
  }
  #record(head = this.world().head) { return this.#records.at(head).get("reflection")?.value }
  #schedule(attempts: number): void {
    if (this.#retry !== undefined || this.#abort.signal.aborted) return
    const inMs = this.retryMs * attempts
    this.logger?.info("reflection.episode.retry", { attempt: attempts, inMs })
    this.#retry = setTimeout(() => { this.#retry = undefined; this.#due = true; this.#wake() }, inMs)
  }
  #recheck(at: number | undefined): void {
    clearTimeout(this.#check); this.#check = undefined
    if (at === undefined || this.#abort.signal.aborted) return
    this.#check = setTimeout(() => { this.#check = undefined; this.#wake() }, Math.min(Math.max(at - this.now(), 0) + 50, 2_147_483_647))
    this.#check.unref?.()
  }
  #wake(): void {
    if (this.busy || this.#abort.signal.aborted || this.reflection.target() === undefined) return
    let work: Work | undefined
    try { work = this.#work() }
    catch (error) {
      // An unreadable graph is not retried per event; the bounded timer is the only road back.
      this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) })
      this.#schedule(1)
      return
    }
    if (work === undefined) return
    this.#due = false
    let failed = false
    this.#running = this.#perform(work).catch(error => {
      if (this.#abort.signal.aborted) return
      failed = true
      this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) })
    }).finally(() => {
      this.#running = undefined
      if (failed) this.#schedule(1)
      else this.#wake()
    })
  }

  #conversations(record: Readonly<Record<string, Json>> | undefined): readonly Conversation[] {
    const world = this.world()
    const sessions = world.sessions({ ended: !this.#listedEnded })
    this.#listedEnded = true
    const listed = new Set(sessions.map(session => session.sessid.toString()))
    for (const [key, sessid] of this.#tracked) if (!listed.has(key)) {
      const state = world.execution(sessid)
      if (state === undefined) { this.#tracked.delete(key); continue }
      sessions.push({ sessid, head: state.registers.head, status: state.status, busy: false })
    }
    const pending = new Set(pendingOf(record?.pending).map(held => held.conversation))
    const assessed = strings(record?.assessed), cursors = strings(record?.cursors)
    return sessions.flatMap(session => {
      const id = reference(session.sessid)
      let kind = this.#kinds.get(id)
      if (kind === undefined) {
        const target = routineOf(this.memory, session.sessid)?.target
        this.#kinds.set(id, kind = (target === undefined ? undefined : this.accepts(target)) ?? null)
      }
      if (kind === null) return []
      const conversation = { id, sessid: session.sessid, head: session.head, kind, ended: session.status === "terminal" && kind === "voice" }
      // An ended call with nothing left to assess or review leaves the watch; new input selects it live again.
      if (conversation.ended && !pending.has(id) && this.#timeline(conversation, assessed[id] ?? cursors[id] ?? null).passages.every(held => held.passage.role !== "person")) {
        this.#tracked.delete(session.sessid.toString())
        this.#timelines.delete(id)
        return []
      }
      this.#tracked.set(session.sessid.toString(), session.sessid)
      return [conversation]
    })
  }
  #timeline(conversation: Conversation, after: string | null) {
    const key = `${conversation.head}|${after}`
    let cached = this.#timelines.get(conversation.id)
    if (cached?.key !== key) {
      const scanned = timeline(this.memory, conversation.head, conversation.kind === "voice", after)
      // A backlog longer than the scan is skipped with a warning rather than blocking review forever.
      if (!scanned.whole && after !== null) this.logger?.warn("reflection.backlog.skipped", { conversation: conversation.id, after })
      this.#timelines.set(conversation.id, cached = { key, ...scanned })
    }
    return cached
  }

  #work(): Work | undefined {
    const record = this.#record()
    const held = batchOf(record?.batch)
    if (held !== undefined && held.attempts < ATTEMPTS && (record?.status === "running" || record?.status === "failed")) {
      if (record.status === "failed" && !this.#due) { this.#schedule(held.attempts); return undefined }
      const passages = decodeJson(this.memory.get(parseReference(held.passages, "reflection batch"))!.data()) as readonly Passage[]
      return { kind: "resume", batch: held, passages }
    }
    const now = this.now()
    const cursors = strings(record?.cursors), assessed = strings(record?.assessed)
    const pending = pendingOf(record?.pending)
    const conversations = this.#conversations(record)
    let wake: number | undefined
    const later = (at: number): void => { wake = wake === undefined ? at : Math.min(wake, at) }
    // One cheap classification tags each closed episode. The last episode of a conversation closes after quiet on
    // the machine's clock, or when its call ended; the chat never ends, so quiet alone closes it.
    for (const conversation of conversations) {
      const episodes = segment(this.#timeline(conversation, assessed[conversation.id] ?? cursors[conversation.id] ?? null).passages, this.policy.quietMs)
      const first = episodes[0]
      if (first === undefined) continue
      const last = episodes.at(-1)!
      const closed = episodes.length > 1 || conversation.ended || last.last !== undefined && now - last.last > this.policy.quietMs
      if (closed) return { kind: "assess", conversation, episode: first }
      if (last.last !== undefined) later(last.last + this.policy.quietMs)
    }
    // A weak episode nothing salient came for expires, oldest first in its conversation, and costs nothing.
    const expired: Pending[] = []
    for (const [index, held] of pending.entries()) {
      const earlier = pending.slice(0, index).filter(other => other.conversation === held.conversation)
      if (held.score >= this.policy.salient) continue
      if (held.at + this.policy.captureMs <= now && earlier.every(other => expired.includes(other))) expired.push(held)
      else later(held.at + this.policy.captureMs)
    }
    if (expired.length) return { kind: "expire", expired }
    const reviews = reviewsOf(record?.reviews).filter(at => at + this.policy.windowMs > now)
    const due = pending.some(held => held.score >= this.policy.salient) || pending.reduce((sum, held) => sum + held.score, 0) >= this.policy.sum
    if (due && reviews.length >= this.policy.daily) {
      later(Math.min(...reviews) + this.policy.windowMs)
      if (record?.status !== "capped") return { kind: "expire", expired: [] }
    } else if (due) {
      const batch = this.#batch(conversations, cursors, pending)
      if (batch !== undefined) return batch
    }
    this.#recheck(wake)
    return undefined
  }

  /** The pending episodes, oldest first, within the review's bounds. Responses are cut to their gist; the person's words
   * stay whole. What does not fit is drained by the next review. */
  #batch(conversations: readonly Conversation[], cursors: Readonly<Record<string, string>>, pending: readonly Pending[]): Work | undefined {
    const passages: Passage[] = [], covers: Record<string, string> = {}, done: string[] = []
    let characters = 0, full = false
    for (const id of new Set(pending.map(held => held.conversation))) {
      const conversation = conversations.find(held => held.id === id)
      if (conversation === undefined || full) continue
      const ends = pending.filter(held => held.conversation === id).map(held => held.end)
      const episodes = segment(this.#timeline(conversation, cursors[id] ?? null).passages, this.policy.quietMs)
      const through = episodes.findLastIndex(episode => ends.includes(episode.end))
      for (const episode of episodes.slice(0, through + 1)) {
        for (const { passage } of episode.passages) {
          const person = passage.role === "person"
          const text = person || passage.text.length <= RESPONSE_CHARACTERS ? passage.text : passage.text.slice(0, RESPONSE_CHARACTERS)
          if (passages.length >= this.policy.passages || characters + text.length > this.policy.characters) { full = true; break }
          passages.push(text === passage.text ? passage : { ...passage, text, complete: false })
          characters += text.length
          if (person) covers[id] = passage.source
        }
        if (full) break
        if (ends.includes(episode.end)) done.push(episode.end)
      }
    }
    if (!Object.keys(covers).length) return undefined
    return { kind: "review", batch: { covers, done, passages: reference(appendValue(this.memory, passagesJson(passages))), attempts: 0 }, passages }
  }

  async #perform(work: Work): Promise<void> {
    if (work.kind === "assess") return this.#assess(work.conversation, work.episode)
    if (work.kind === "expire") {
      if (!work.expired.length) {
        this.logger?.info("reflection.review.capped", { daily: this.policy.daily })
        return this.#publish(() => ({ status: "capped" }))
      }
      for (const held of work.expired) this.logger?.info("reflection.episode.expired", { conversation: held.conversation, score: held.score })
      return this.#publish(prior => ({
        cursors: { ...strings(prior?.cursors), ...Object.fromEntries(work.expired.map(held => [held.conversation, held.end])) },
        pending: pendingOf(prior?.pending).filter(held => !work.expired.some(gone => gone.end === held.end)),
        status: "expired",
      }))
    }
    return this.#review(work.batch, work.passages, work.kind === "resume")
  }

  async #assess(conversation: Conversation, episode: Episode): Promise<void> {
    const people = episode.passages.map(held => held.passage).filter(held => held.role === "person" || held.role === "heard")
    const shown = (people.length ? people : episode.passages.map(held => held.passage)).slice(-16)
    const snapshot = this.reflection.understanding.read()
    const score = await classify(this.memory, this.world(), this.classifier!, {
      observations: shown.map(held => ({ source: held.source, text: `[${held.role}; ${held.complete ? "complete" : "partial"}; via ${held.via}; from ${held.from}] ${held.text}`.slice(0, 8000) })),
      current: jsonText(snapshot.entries).slice(0, 16000),
    }, value => noul(value, "review"), this.timeoutMs, this.#abort.signal)
    if (score === undefined) throw new Error("reflection classifier returned no review decision")
    this.logger?.info("reflection.episode.assessed", { conversation: conversation.id, score, passages: episode.passages.length })
    const at = episode.last ?? this.now()
    await this.#publish(prior => ({
      assessed: { ...strings(prior?.assessed), [conversation.id]: episode.end },
      pending: [...pendingOf(prior?.pending), { conversation: conversation.id, end: episode.end, score, at }],
      status: "assessed",
    }))
  }

  async #review(batch: Batch, passages: readonly Passage[], resumed: boolean): Promise<void> {
    if (!resumed || this.#record()?.status !== "running") await this.#publish(() => ({ status: "running", batch }))
    let result: Address
    try {
      result = await this.reflection.run(passages, this.#focus(), jsonText({ batch: batch.passages, attempt: batch.attempts }), undefined, this.#abort.signal)
    } catch (error) {
      this.#abort.signal.throwIfAborted()
      return this.#fail({ ...batch, attempts: batch.attempts + 1 }, error)
    }
    const at = this.now()
    await this.#publish(prior => ({
      cursors: { ...strings(prior?.cursors), ...batch.covers },
      pending: pendingOf(prior?.pending).filter(held => !batch.done.includes(held.end)),
      reviews: [...reviewsOf(prior?.reviews).filter(time => time + this.policy.windowMs > at), at],
      status: "reviewed", receipt: reference(result),
    }))
  }

  /** What a review is asked. Past three quarters of either host limit it is also asked to make room, since a revision
   * past them is refused and no eviction drops an obligation silently. */
  #focus(): string {
    const usage = this.reflection.understanding.usage()
    const full = usage.entries >= usage.maxEntries * 0.75 || usage.bytes >= usage.maxBytes * 0.75
    return [
      "Review these closed episodes together as one account of the person. Add what is new, attach supporting evidence to claims it confirms, and revise a claim only when the evidence contradicts it: an explicit correction revises at once, an episodic contradiction is recorded as counterevidence until it recurs. Learn from actual responses to earlier help. Preserve uncertainty and do not contact the person.",
      full ? `The understanding holds ${usage.entries} of ${usage.maxEntries} entries and ${usage.bytes} of ${usage.maxBytes} bytes. Make room: remove resolved and retracted entries, and merge entries that state one claim.` : "",
    ].filter(Boolean).join(" ")
  }

  async #fail(batch: Batch, error: unknown): Promise<void> {
    const reason = errorMessage(error).slice(0, 1000)
    this.logger?.warn("reflection.episode.failed", { attempt: batch.attempts, reason })
    const exhausted = batch.attempts >= ATTEMPTS
    // An exhausted batch stops asking for review: its episodes weigh nothing, ride along with the next salient one or
    // expire. A restart grants it no new round.
    await this.#publish(prior => ({
      status: "failed", batch: exhausted ? null : batch, reason,
      ...(exhausted ? { pending: pendingOf(prior?.pending).map(held => batch.done.includes(held.end) || Object.values(batch.covers).includes(held.end) ? { ...held, score: 0 } : held) } : {}),
    }))
    if (!exhausted) this.#schedule(batch.attempts)
    else this.logger?.warn("reflection.episode.exhausted", { attempts: batch.attempts })
  }

  async #publish(change: (prior: Readonly<Record<string, Json>> | undefined) => Fields): Promise<void> {
    await this.world().publish(VIA, head => {
      const prior = this.#record(head)
      const next = change(prior)
      const batch = next.batch !== undefined ? next.batch : next.status === "running" || next.status === "failed" ? prior?.batch ?? null : null
      return { value: appendValue(this.memory, {
        id: "reflection",
        cursors: next.cursors ?? prior?.cursors ?? {},
        assessed: next.assessed ?? prior?.assessed ?? {},
        pending: (next.pending ?? pendingOf(prior?.pending)) as unknown as Json,
        reviews: (next.reviews ?? reviewsOf(prior?.reviews)) as unknown as Json,
        status: next.status ?? prior?.status ?? null,
        batch: batch as unknown as Json,
        receipt: next.receipt ?? null,
        reason: next.reason ?? "",
      }) }
    }, undefined, this.#abort.signal)
  }
}
