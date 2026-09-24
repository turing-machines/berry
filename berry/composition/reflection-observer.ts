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
import type { Episodes, TimedAt } from "./episodes.ts"
import { passagesJson, type Episode, type Passage } from "./reflection-evidence.ts"
import { BYTES_PER_TOKEN, fitPassages } from "./context-fit.ts"
import type { Reflection } from "./reflection.ts"

const VIA = "host:reflection-observer"
/** Classifications of one episode, and reviews of one batch, before they stop asking for one. The counts are graph
 * data, so neither a restart nor a parked activation grants a poisoned episode or batch a new round. */
const ATTEMPTS = 3
/** The bytes a classifier's own prompt and questions take beside its argument, and its window when none is known. */
const PROMPT_BYTES = 16_384
const CLASSIFIER_TOKENS = 32_000

/** When reflection runs and what it may cost. Every rule reads the record and the machine's clock, so a hosted,
 * desktop or self-hosted machine reflects alike; the host only decides when the process is awake to do it, and what
 * came due while it slept is done when it wakes. The episode itself, and its quiet, belong to `Episodes`. */
export type ReflectionPolicy = Readonly<{
  /** A weak episode waits this long for a salient one to be reviewed with, then expires unreviewed. */
  captureMs: number
  /** At most `daily` reviews in any window of `windowMs`: the bound on what reflection costs a machine. */
  windowMs: number
  daily: number
  /** An episode scoring at least this is reviewed at once, with the weak ones still waiting. */
  salient: number
  /** Weak episodes are reviewed together once their scores add up to this. */
  sum: number
}>

export const REFLECTION_POLICY: ReflectionPolicy = Object.freeze({
  captureMs: 24 * 3_600_000, windowMs: 24 * 3_600_000, daily: 6, salient: 0.7, sum: 1.5,
})

/** An assessed episode waiting for review, by its span on the machine's clock. */
type Pending = Readonly<{ from: number; to: number; score: number }>
/** The unit of review, published before its first generation and resumed whole after a restart: a batch recomputed
 * from the live graph would differ by any later reply, miss the standing execution and leave it running unowned.
 * `through` is the instant it reviews up to; `done` the waiting episodes it covers whole. */
type Batch = Readonly<{ through: number; done: readonly number[]; passages: string; attempts: number }>
/** The closed episode, by the instant it ends, whose classification failed, and how often. */
type Assessing = Readonly<{ to: number; attempts: number }>
type Work =
  | Readonly<{ kind: "start" }>
  | Readonly<{ kind: "resume"; batch: Batch; passages: readonly Passage[] }>
  | Readonly<{ kind: "assess"; episode: Episode; attempts: number }>
  | Readonly<{ kind: "unassessed"; episode: Episode }>
  | Readonly<{ kind: "settle"; episode: Episode }>
  | Readonly<{ kind: "expire"; expired: readonly Pending[] }>
  | Readonly<{ kind: "capped" }>
  | Readonly<{ kind: "review"; batch: Batch; passages: readonly Passage[] }>
type Fields = Partial<Readonly<{ reviewed: number; assessed: number; pending: readonly Pending[]; reviews: readonly number[]; status: string; batch: Batch | null; assessing: Assessing | null; receipt: string; reason: string }>>

const numberOf = (value: Json | undefined): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined
const pendingOf = (value: Json | undefined): readonly Pending[] => Array.isArray(value) ? value.flatMap(item => isJsonObject(item)
  && typeof item.from === "number" && typeof item.to === "number" && typeof item.score === "number" ? [{ from: item.from, to: item.to, score: item.score }] : []) : []
const reviewsOf = (value: Json | undefined): readonly number[] => Array.isArray(value) ? value.filter((at): at is number => typeof at === "number") : []
const batchOf = (value: Json | undefined): Batch | undefined => {
  if (!isJsonObject(value) || typeof value.through !== "number" || typeof value.passages !== "string" || typeof value.attempts !== "number" || !Array.isArray(value.done)) return undefined
  return { through: value.through, done: value.done.filter((to): to is number => typeof to === "number"), passages: value.passages, attempts: value.attempts }
}
const assessingOf = (value: Json | undefined): Assessing | undefined => isJsonObject(value) && typeof value.to === "number" && typeof value.attempts === "number" ? { to: value.to, attempts: value.attempts } : undefined
/** Only the person's own words make an episode theirs: heard voices are never attributed to them, so an episode of
 * those alone holds nothing a review may learn (2026-09-23: two reviews of a recording of other speakers each spent a
 * generation to answer that nothing in it was the person's). */
const said = (episode: Episode): boolean => episode.passages.some(held => held.passage.role === "person")

/** Reflection on-action. Whatever the channel, an episode closes when quiet on every channel closes it; one cheap
 * classification tags it; a salient episode, or weak ones that add up, are reviewed together in one bounded batch,
 * at most `daily` times a window. Two watermarks on the machine's clock (assessed through, reviewed through) and the
 * waiting episodes are graph data, never a second queue or a clock poll. */
export class ReflectionObserver {
  readonly #records: RecordedValues
  /** The understanding's revision receipts, by the identity of the review that wrote them. */
  readonly #receipts: RecordedValues
  readonly #abort = new AbortController()
  #unsubscribe: (() => void) | undefined
  #running: Promise<void> | undefined
  /** A failed batch or step waits for this timer; it keeps the machine awake while it stands. */
  #retry: ReturnType<typeof setTimeout> | undefined
  #due = false
  /** The next instant something comes due without an event: an episode closing, a weak one expiring, the window
   * reopening. It keeps nothing awake; a machine that sleeps through it does the work when it wakes. */
  #check: ReturnType<typeof setTimeout> | undefined
  readonly memory: Memory
  readonly world: () => World
  readonly reflection: Reflection
  readonly episodes: Episodes
  readonly classifier: Address | undefined
  readonly logger: Logger | undefined
  readonly policy: ReflectionPolicy
  readonly timeoutMs: number
  readonly retryMs: number
  constructor(
    memory: Memory,
    world: () => World,
    reflection: Reflection,
    episodes: Episodes,
    classifier: Address | undefined,
    options: Readonly<{ logger?: Logger; policy?: ReflectionPolicy; timeoutMs?: number; retryMs?: number }> = {},
  ) {
    const policy = options.policy ?? REFLECTION_POLICY
    for (const bound of [policy.captureMs, policy.windowMs]) if (!Number.isSafeInteger(bound) || bound < 1 || bound > 2_147_483_647) throw new Error("reflection spans must fit positive timer bounds")
    if (!Number.isSafeInteger(policy.daily) || policy.daily < 1) throw new Error("reflection needs a positive daily review bound")
    if (!(policy.salient > 0 && policy.salient <= 1 && policy.sum > 0)) throw new Error("reflection thresholds must be positive, the salient one at most 1")
    const retryMs = options.retryMs ?? 30_000
    if (!Number.isSafeInteger(retryMs) || retryMs < 1 || retryMs * ATTEMPTS > 2_147_483_647) throw new Error("reflection retry delay and its backoff must fit positive timer bounds")
    this.memory = memory
    this.world = world
    this.reflection = reflection
    this.episodes = episodes
    this.classifier = classifier
    this.logger = options.logger
    this.policy = policy
    this.timeoutMs = options.timeoutMs ?? 8000
    this.retryMs = retryMs
    this.#records = new RecordedValues(memory, VIA)
    this.#receipts = new RecordedValues(memory, "host:reflection")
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
    this.#check = setTimeout(() => { this.#check = undefined; this.#wake() }, Math.min(Math.max(at - this.episodes.now(), 0) + 50, 2_147_483_647))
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

  #work(): Work | undefined {
    const record = this.#record()
    const held = batchOf(record?.batch)
    if (held !== undefined && held.attempts < ATTEMPTS && (record?.status === "running" || record?.status === "failed")) {
      if (record.status === "failed" && !this.#due) { this.#schedule(held.attempts); return undefined }
      const passages = decodeJson(this.memory.get(parseReference(held.passages, "reflection batch"))!.data()) as readonly Passage[]
      return { kind: "resume", batch: held, passages }
    }
    const reviewed = numberOf(record?.reviewed), assessed = numberOf(record?.assessed)
    // Reflection begins where it is first started: history before it is not reviewed afresh.
    if (reviewed === undefined || assessed === undefined) return { kind: "start" }
    this.episodes.release(reviewed)
    const now = this.episodes.now()
    let wake: number | undefined
    const later = (at: number): void => { wake = wake === undefined ? at : Math.min(wake, at) }
    // One cheap classification tags each closed episode; one with nothing of the person in it is settled free.
    const { episodes, closes } = this.episodes.closed(assessed)
    const next = episodes[0]
    if (next !== undefined) {
      if (!said(next)) return { kind: "settle", episode: next }
      // A failed classification waits for the retry timer, as a failed batch does; one that failed every attempt waits
      // weightless. Retrying every half minute without end spent a classifier call each time (staging 2026-09-23).
      const tried = assessingOf(record?.assessing)
      const attempts = tried?.to === next.to ? tried.attempts : 0
      if (attempts >= ATTEMPTS) return { kind: "unassessed", episode: next }
      if (attempts > 0 && !this.#due) { this.#schedule(attempts); return undefined }
      return { kind: "assess", episode: next, attempts }
    }
    if (closes !== undefined) later(closes)
    // A weak episode nothing salient came for expires, oldest first, and costs nothing.
    const pending = pendingOf(record?.pending)
    const expired: Pending[] = []
    for (const held of pending) {
      if (held.score >= this.policy.salient) break
      if (held.to + this.policy.captureMs > now) { later(held.to + this.policy.captureMs); break }
      expired.push(held)
    }
    if (expired.length) return { kind: "expire", expired }
    const reviews = reviewsOf(record?.reviews).filter(at => at + this.policy.windowMs > now)
    const due = pending.some(held => held.score >= this.policy.salient) || pending.reduce((sum, held) => sum + held.score, 0) >= this.policy.sum
    if (due && reviews.length >= this.policy.daily) {
      later(Math.min(...reviews) + this.policy.windowMs)
      if (record?.status !== "capped") return { kind: "capped" }
    } else if (due) {
      const batch = this.#batch(reviewed, pending)
      if (batch !== undefined) return batch
    }
    this.#recheck(wake)
    return undefined
  }

  /** Everything after the reviewed watermark through the last waiting episode, in one review: the review fits it to
   * its model's window, so nothing waits for a later pass. */
  #batch(reviewed: number, pending: readonly Pending[]): Work | undefined {
    const last = pending.at(-1)
    if (last === undefined) return undefined
    const passages = this.episodes.timeline(reviewed).filter(held => held.at <= last.to).map((held: TimedAt) => held.passage)
    if (!passages.length) return undefined
    return { kind: "review", batch: { through: last.to, done: pending.map(held => held.to), passages: reference(appendValue(this.memory, passagesJson(passages))), attempts: 0 }, passages }
  }

  async #perform(work: Work): Promise<void> {
    switch (work.kind) {
      case "start": {
        // Watermarks are inclusive: what happened in the very millisecond reflection starts is still new to it.
        const now = this.episodes.now() - 1
        return this.#publish(() => ({ reviewed: now, assessed: now, pending: [], reviews: [], status: "started" }))
      }
      case "assess": return this.#assess(work.episode, work.attempts)
      case "unassessed":
        // Like an exhausted batch's episodes, it weighs nothing: it rides along with the next salient episode or expires.
        this.logger?.warn("reflection.episode.unassessed", { from: work.episode.from, to: work.episode.to, attempts: ATTEMPTS })
        return this.#publish(prior => ({
          assessed: work.episode.to, pending: [...pendingOf(prior?.pending), { from: work.episode.from, to: work.episode.to, score: 0 }],
          status: "unassessed", assessing: null,
        }))
      case "settle":
        // Nothing of the person to learn from: the watermarks pass it, and reviewed too when nothing waits before it.
        return this.#publish(prior => ({ assessed: work.episode.to, ...(pendingOf(prior?.pending).length ? {} : { reviewed: work.episode.to }), status: "settled" }))
      case "expire":
        for (const held of work.expired) this.logger?.info("reflection.episode.expired", { from: held.from, to: held.to, score: held.score })
        return this.#publish(prior => {
          const rest = pendingOf(prior?.pending).filter(held => !work.expired.some(gone => gone.to === held.to))
          return { reviewed: Math.max(numberOf(prior?.reviewed) ?? 0, work.expired.at(-1)!.to), pending: rest, status: "expired" }
        })
      case "capped":
        this.logger?.info("reflection.review.capped", { daily: this.policy.daily })
        return this.#publish(() => ({ status: "capped" }))
      default: return this.#review(work.batch, work.passages, work.kind === "resume")
    }
  }

  /** The whole episode and what is already understood, within the classifier's window. The understanding takes at
   * most a quarter of it, whole when it fits and as its compact portrait otherwise; the episode takes the rest and is
   * fitted, never cut to its last lines. */
  async #assess(episode: Episode, attempts: number): Promise<void> {
    const room = (this.reflection.windowOf(this.classifier!) ?? CLASSIFIER_TOKENS) * BYTES_PER_TOKEN - PROMPT_BYTES
    const snapshot = this.reflection.understanding.read()
    const whole = jsonText({ entries: snapshot.entries, ...(snapshot.account === undefined ? {} : { account: snapshot.account }) })
    const current = Buffer.byteLength(whole) <= room / 4 ? whole : decodeJson(this.memory.get(this.reflection.understanding.portrait())!.data()) as string
    const shown = fitPassages(episode.passages.map(held => held.passage), room - Buffer.byteLength(current))
    let score: number | undefined
    try {
      score = await classify(this.memory, this.world(), this.classifier!, {
        observations: shown.map(held => ({ source: held.source, text: `[${held.role}; ${held.complete ? "complete" : "partial"}; via ${held.via}; from ${held.from}] ${held.text}` })),
        current,
      }, value => noul(value, "review"), this.timeoutMs, this.#abort.signal)
      if (score === undefined) throw new Error("reflection classifier returned no review decision")
    } catch (error) {
      this.#abort.signal.throwIfAborted()
      const reason = errorMessage(error).slice(0, 1000)
      this.logger?.warn("reflection.episode.unclassified", { from: episode.from, to: episode.to, attempt: attempts + 1, reason })
      // The attempt is graph data before the retry timer runs: a restart waits for it too and grants no new round.
      return this.#publish(() => ({ status: "failed", batch: null, assessing: { to: episode.to, attempts: attempts + 1 }, reason }))
    }
    this.logger?.info("reflection.episode.assessed", { from: episode.from, to: episode.to, score, passages: episode.passages.length })
    await this.#publish(prior => ({
      assessed: episode.to,
      pending: [...pendingOf(prior?.pending), { from: episode.from, to: episode.to, score }],
      status: "assessed", assessing: null,
    }))
  }

  async #review(batch: Batch, passages: readonly Passage[], resumed: boolean): Promise<void> {
    const id = jsonText({ batch: batch.passages, attempt: batch.attempts })
    // The revision and its acknowledgment are two publications: a batch resumed after a restart between them has
    // landed, and a second review would write its facts again under the newer snapshot.
    const landed = resumed ? this.#receipts.at(this.world().head).get(id)?.address : undefined
    if (landed === undefined && (!resumed || this.#record()?.status !== "running")) await this.#publish(() => ({ status: "running", batch }))
    let result: Address
    try {
      result = landed ?? await this.reflection.run(passages, this.#focus(), id, undefined, this.#abort.signal)
    } catch (error) {
      this.#abort.signal.throwIfAborted()
      return this.#fail({ ...batch, attempts: batch.attempts + 1 }, error)
    }
    const at = this.episodes.now()
    await this.#publish(prior => ({
      reviewed: Math.max(numberOf(prior?.reviewed) ?? 0, batch.through),
      pending: pendingOf(prior?.pending).filter(held => !batch.done.includes(held.to)),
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
      ...(exhausted ? { pending: pendingOf(prior?.pending).map(held => held.to <= batch.through ? { ...held, score: 0 } : held) } : {}),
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
        reviewed: next.reviewed ?? numberOf(prior?.reviewed) ?? null,
        assessed: next.assessed ?? numberOf(prior?.assessed) ?? null,
        pending: (next.pending ?? pendingOf(prior?.pending)) as unknown as Json,
        reviews: (next.reviews ?? reviewsOf(prior?.reviews)) as unknown as Json,
        status: next.status ?? prior?.status ?? null,
        batch: batch as unknown as Json,
        assessing: (next.assessing !== undefined ? next.assessing : assessingOf(prior?.assessing) ?? null) as unknown as Json,
        receipt: next.receipt ?? null,
        reason: next.reason ?? "",
      }) }
    }, undefined, this.#abort.signal)
  }
}
