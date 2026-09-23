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
import { episodes, passagesJson, type Passage } from "./reflection-evidence.ts"
import type { Reflection } from "./reflection.ts"

const VIA = "host:reflection-observer"
/** Reviews of one batch before it waits for new input. The count is graph data,
 * so neither a restart nor a parked activation grants a poisoned batch a new round. */
const ATTEMPTS = 3

/** The unit of review. Published before its first generation and resumed whole
 * after a restart: a window recomputed from the live graph would differ by any
 * later reply, miss the standing execution and leave it running unowned. */
type Batch = Readonly<{ conversation: string; latest: string; observed: string; count: number; passages: string; classified: boolean; attempts: number }>
type Candidate = Readonly<{ batch: Batch; passages: readonly Passage[]; resumed: boolean }>
type Recent = ReturnType<typeof episodes>

const batchOf = (value: Json | undefined): Batch | undefined => {
  if (!isJsonObject(value)) return undefined
  const { conversation, latest, observed, count, passages, classified, attempts } = value
  return typeof conversation === "string" && typeof latest === "string" && typeof observed === "string" && typeof passages === "string"
    && typeof count === "number" && typeof classified === "boolean" && typeof attempts === "number" ? { conversation, latest, observed, count, passages, classified, attempts } : undefined
}

/** Durable review cursors over conversations, not a second memory or work queue.
 * A periodic review is measured in new episodes, never a busy clock poll. */
export class ReflectionObserver {
  readonly #records: RecordedValues
  readonly #abort = new AbortController()
  /** Conversation windows by session head; a wake that changed no conversation rescans nothing. */
  readonly #recent = new Map<string, Readonly<{ head: string; recent: Recent }>>()
  /** A session's routine is fixed at its origin; each wake otherwise read every origin the machine ever held. */
  readonly #kinds = new Map<string, "chat" | "voice" | null>()
  /** Conversations that may hold unreviewed evidence. Live ones are listed on every wake; an ended one stays here,
   * read by identity, until its evidence is reviewed. The whole record is listed once, at the first wake. */
  readonly #tracked = new Map<string, Address>()
  #listedEnded = false
  #unsubscribe: (() => void) | undefined
  #running: Promise<void> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  /** A failed batch waits for its timer; only the timer makes it due again. */
  #due = false
  readonly memory: Memory
  readonly world: () => World
  readonly reflection: Reflection
  readonly accepts: (target: Address) => "chat" | "voice" | undefined
  readonly classifier: Address | undefined
  readonly logger: Logger | undefined
  readonly every: number
  readonly timeoutMs: number
  readonly retryMs: number
  constructor(
    memory: Memory,
    world: () => World,
    reflection: Reflection,
    accepts: (target: Address) => "chat" | "voice" | undefined,
    classifier: Address | undefined,
    logger?: Logger,
    every = 4,
    timeoutMs = 8000,
    retryMs = 30_000,
  ) {
    if (!Number.isSafeInteger(every) || every < 1) throw new Error("reflection period must be a positive episode count")
    if (!Number.isSafeInteger(retryMs) || retryMs < 1 || retryMs * ATTEMPTS > 2_147_483_647) throw new Error("reflection retry delay and its backoff must fit positive timer bounds")
    this.memory = memory
    this.world = world
    this.reflection = reflection
    this.accepts = accepts
    this.classifier = classifier
    this.logger = logger
    this.every = every
    this.timeoutMs = timeoutMs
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
    clearTimeout(this.#retry)
    this.#retry = undefined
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
  #wake(): void {
    if (this.busy || this.#abort.signal.aborted || this.reflection.target() === undefined) return
    let candidate: Candidate | undefined
    try { candidate = this.#candidate() }
    catch (error) {
      // An unreadable graph is not retried per event; the bounded timer is the only road back.
      this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) })
      this.#schedule(1)
      return
    }
    if (candidate === undefined) return
    this.#due = false
    let failed = false
    this.#running = this.#review(candidate).catch(error => {
      if (this.#abort.signal.aborted) return
      failed = true
      this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) })
    }).finally(() => {
      this.#running = undefined
      if (failed) this.#schedule(1)
      else this.#wake()
    })
  }
  #conversations() {
    const listed = new Set<string>()
    const world = this.world()
    const sessions = world.sessions({ ended: !this.#listedEnded })
    this.#listedEnded = true
    const seen = new Set(sessions.map(session => session.sessid.toString()))
    for (const [key, sessid] of this.#tracked) if (!seen.has(key)) {
      const state = world.execution(sessid)
      if (state === undefined) { this.#tracked.delete(key); continue }
      sessions.push({ sessid, head: state.registers.head, status: state.status, busy: false })
    }
    const held = sessions.flatMap(session => {
      const id = reference(session.sessid)
      let kind = this.#kinds.get(id)
      if (kind === undefined) {
        const target = routineOf(this.memory, session.sessid)?.target
        this.#kinds.set(id, kind = (target === undefined ? undefined : this.accepts(target)) ?? null)
      }
      if (kind === null) return []
      this.#tracked.set(session.sessid.toString(), session.sessid)
      const head = session.head.toString()
      listed.add(id)
      let cached = this.#recent.get(id)
      if (cached?.head !== head) this.#recent.set(id, cached = { head, recent: episodes(this.memory, session.head, kind === "voice") })
      return [{ id, session, kind, recent: cached.recent }]
    })
    for (const id of this.#recent.keys()) if (!listed.has(id)) this.#recent.delete(id)
    return held
  }
  #candidate(): Candidate | undefined {
    const record = this.#record()
    const held = batchOf(record?.batch)
    if (held !== undefined && held.attempts < ATTEMPTS && (record?.status === "running" || record?.status === "failed")) {
      if (record.status === "failed" && !this.#due) { this.#schedule(held.attempts); return undefined }
      const passages = decodeJson(this.memory.get(parseReference(held.passages, "reflection batch"))!.data()) as readonly Passage[]
      return { batch: held, passages, resumed: true }
    }
    const cursors = isJsonObject(record?.cursors) ? record.cursors : {}
    const exhausted = isJsonObject(record?.exhausted) ? record.exhausted : {}
    const conversations = this.#conversations()
    for (const { id, session, kind, recent } of conversations) {
      // An ended conversation whose evidence was all reviewed leaves the watch; new input selects it live again.
      if (session.status === "terminal" && (recent.inputs.length === 0 || cursors[id] === recent.inputs.at(-1) || exhausted[id] === recent.inputs.at(-1))) {
        this.#tracked.delete(session.sessid.toString())
        continue
      }
      if (session.status === "ready") continue
      // Chat is reviewed after its answer; voice can park awaiting more speech.
      if (kind === "chat" && session.status !== "terminal") continue
      const observed = recent.inputs.at(-1)
      if (observed === undefined || cursors[id] === observed) continue
      // An exhausted batch waits for new input from its conversation.
      if (exhausted[id] === observed) continue
      const related = conversations.filter(other => other.id !== id).flatMap(other => other.recent.passages.slice(-4)).slice(-8)
      const window = episodes(this.memory, session.head, kind === "voice", { after: typeof cursors[id] === "string" ? cursors[id] : null, limit: 16 - related.length })
      const latest = window.inputs.at(-1)
      if (latest === undefined || latest === cursors[id]) continue
      const at = window.inputs.indexOf(String(cursors[id] ?? ""))
      const count = Number(record?.pending ?? 0) + window.inputs.length - at - 1
      const passages = [...related, ...window.passages]
      return { batch: { conversation: id, latest, observed, count, passages: reference(appendValue(this.memory, passagesJson(passages))), classified: false, attempts: 0 }, passages, resumed: false }
    }
    return undefined
  }
  async #publish(fields: Readonly<{ status: string; batch: Batch | null; of?: Batch; receipt?: Json; reason?: string; advance?: boolean; pending?: number }>): Promise<void> {
    await this.world().publish(VIA, head => {
      const prior = this.#record(head)
      const cursors = isJsonObject(prior?.cursors) ? prior.cursors : {}
      const batch = fields.batch ?? fields.of
      const exhausted = Object.fromEntries(Object.entries(isJsonObject(prior?.exhausted) ? prior.exhausted : {}).filter(([id]) => id !== batch?.conversation))
      if (batch !== undefined && batch.attempts >= ATTEMPTS) exhausted[batch.conversation] = batch.observed
      // New input does not invalidate an immutable batch. Advance only its
      // covered evidence; a failed attempt never acknowledges unread work.
      return { value: appendValue(this.memory, {
        id: "reflection", cursors: fields.advance && batch !== undefined ? { ...cursors, [batch.conversation]: batch.latest } : cursors, exhausted,
        latest: batch?.latest ?? prior?.latest ?? null, pending: fields.pending ?? prior?.pending ?? 0,
        status: fields.status, batch: fields.batch !== null && fields.batch.attempts < ATTEMPTS ? fields.batch : null, receipt: fields.receipt ?? null, reason: fields.reason ?? "",
      }) }
    }, undefined, this.#abort.signal)
  }
  async #review({ batch, passages, resumed }: Candidate): Promise<void> {
    if (!batch.classified && batch.count < this.every && this.classifier !== undefined) {
      let review: number | undefined
      try {
        const snapshot = this.reflection.understanding.read()
        review = await classify(this.memory, this.world(), this.classifier, {
          observations: passages.map(held => ({ source: held.source, text: `[${held.role}; ${held.complete ? "complete" : "partial"}; via ${held.via}; from ${held.from}] ${held.text}`.slice(0, 8000) })),
          current: jsonText(snapshot.entries).slice(0, 16000),
        }, value => noul(value, "review"), this.timeoutMs, this.#abort.signal)
        if (review === undefined) throw new Error("reflection classifier returned no review decision")
      } catch (error) {
        this.#abort.signal.throwIfAborted()
        return this.#fail({ ...batch, attempts: batch.attempts + 1 }, error)
      }
      if (review < 0.35) return this.#publish({ status: "deferred", batch: null, of: batch, advance: true, pending: batch.count })
    }
    if (!batch.classified) batch = { ...batch, classified: true }
    if (!resumed || this.#record()?.status !== "running") await this.#publish({ status: "running", batch })
    let result: Address
    try {
      result = await this.reflection.run(passages,
        "Review these recent episodes together. Retain useful new statements, revise working hypotheses, and learn from actual responses to earlier help. Preserve uncertainty and do not contact the person.",
        jsonText({ source: batch.latest, attempt: batch.attempts }), undefined, this.#abort.signal)
    } catch (error) {
      this.#abort.signal.throwIfAborted()
      return this.#fail({ ...batch, attempts: batch.attempts + 1 }, error)
    }
    await this.#publish({ status: "reviewed", batch: null, of: batch, receipt: reference(result), advance: true, pending: 0 })
  }
  async #fail(batch: Batch, error: unknown): Promise<void> {
    const reason = errorMessage(error).slice(0, 1000)
    this.logger?.warn("reflection.episode.failed", { conversation: batch.conversation, attempt: batch.attempts, reason })
    await this.#publish({ status: "failed", batch, reason })
    // Bounded recovery without a busy loop. Exhaustion leaves the cursor
    // untouched: the next input from the conversation opens a new batch.
    if (batch.attempts < ATTEMPTS) this.#schedule(batch.attempts)
    else this.logger?.warn("reflection.episode.exhausted", { conversation: batch.conversation, attempts: batch.attempts })
  }
}
