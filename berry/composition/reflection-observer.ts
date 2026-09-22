import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { isJsonObject, jsonText, type Json } from "../utils/json.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { World } from "../world/world.ts"
import { classify, noul } from "./classification.ts"
import { routineOf } from "./execution.ts"
import { episodes, type Passage } from "./reflection-evidence.ts"
import type { Reflection } from "./reflection.ts"

const VIA = "host:reflection-observer"

/** Durable review cursors over conversations, not a second memory or work queue.
 * A periodic review is measured in new episodes, never a busy clock poll. */
export class ReflectionObserver {
  readonly #records: RecordedValues
  readonly #abort = new AbortController()
  #unsubscribe: (() => void) | undefined
  #running: Promise<void> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #failures = new Map<string, { latest: string; count: number }>()
  #seen = new Map<string, string>()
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
    if (!Number.isSafeInteger(retryMs) || retryMs < 1 || retryMs > 1_073_741_823) throw new Error("reflection retry delay and its backoff must fit positive timer bounds")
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
  #wake(): void {
    if (this.busy || this.#abort.signal.aborted || this.reflection.target() === undefined) return
    const candidate = (() => {
      try { return this.#candidate() }
      catch (error) { this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) }); return undefined }
    })()
    if (candidate === undefined) return
    this.#seen.set(candidate.id, candidate.observed)
    this.#running = this.#review(candidate).catch(error => {
      if (!this.#abort.signal.aborted) this.logger?.warn("reflection.observer.failed", { error: errorMessage(error) })
    }).finally(() => { this.#running = undefined; this.#wake() })
  }
  #candidate() {
    const record = this.#records.at(this.world().head).get("reflection")?.value
    const cursors = isJsonObject(record?.cursors) ? record.cursors : {}
    const conversations = this.world().sessions().flatMap(session => {
      const target = routineOf(this.memory, session.sessid)?.target
      const kind = target === undefined ? undefined : this.accepts(target)
      return kind === undefined ? [] : [{ session, kind, recent: episodes(this.memory, session.head, kind === "voice") }]
    })
    for (const { session, kind, recent } of conversations) {
      if (session.status === "ready") continue
      // Chat is reviewed after its answer; voice can park awaiting more speech.
      if (kind === "chat" && session.status !== "terminal") continue
      const observed = recent.inputs.at(-1)
      if (observed === undefined) continue
      const id = reference(session.sessid)
      if (cursors[id] === observed || this.#seen.get(id) === observed) continue
      const related = conversations.filter(held => !held.session.sessid.equals(session.sessid)).flatMap(held => held.recent.passages.slice(-4)).slice(-8)
      const batch = episodes(this.memory, session.head, kind === "voice", { after: typeof cursors[id] === "string" ? cursors[id] : null, limit: 16 - related.length })
      const latest = batch.inputs.at(-1)
      if (latest === undefined || latest === cursors[id]) continue
      const at = batch.inputs.indexOf(String(cursors[id] ?? ""))
      const count = Number(record?.pending ?? 0) + batch.inputs.length - at - 1
      return { id, latest, observed, count, passages: [...related, ...batch.passages] }
    }
    return undefined
  }
  async #review(candidate: { id: string; latest: string; count: number; passages: readonly Passage[] }): Promise<void> {
    let status = "failed", receipt: Json = null, reason = "", reviewed = false
    try {
      let review = candidate.count >= this.every || this.classifier === undefined
      if (!review) {
        const snapshot = this.reflection.understanding.read()
        const decision = await classify(this.memory, this.world(), this.classifier!, {
          observations: candidate.passages.map(held => ({ source: held.source, text: `[${held.role}; ${held.complete ? "complete" : "partial"}; via ${held.via}; from ${held.from}] ${held.text}`.slice(0, 8000) })),
          current: jsonText(snapshot.entries).slice(0, 16000),
        }, value => noul(value, "review"), this.timeoutMs, this.#abort.signal)
        if (decision === undefined) throw new Error("reflection classifier returned no review decision")
        review = decision >= 0.35
      }
      if (review) {
        const failure = this.#failures.get(candidate.id)
        const attempt = failure?.latest === candidate.latest ? failure.count : 0
        const result = await this.reflection.run(candidate.passages,
          "Review these recent episodes together. Retain useful new statements, revise working hypotheses, and learn from actual responses to earlier help. Preserve uncertainty and do not contact the person.",
          jsonText({ source: candidate.latest, attempt }), undefined, this.#abort.signal)
        receipt = reference(result)
        status = "reviewed"
        reviewed = true
      } else status = "deferred"
    } catch (error) {
      this.#abort.signal.throwIfAborted()
      reason = errorMessage(error).slice(0, 1000)
      this.logger?.warn("reflection.episode.failed", { reason })
    }
    await this.world().publish(VIA, head => {
      const prior = this.#records.at(head).get("reflection")?.value
      const cursors = isJsonObject(prior?.cursors) ? prior.cursors : {}
      // New input does not invalidate an immutable batch. Advance only its
      // covered evidence; a failed attempt never acknowledges unread work.
      return { value: appendValue(this.memory, { id: "reflection", cursors: { ...cursors, ...(status !== "failed" ? { [candidate.id]: candidate.latest } : {}) },
        latest: candidate.latest, pending: reviewed ? 0 : status === "deferred" ? candidate.count : prior?.pending ?? 0, status, receipt, reason }) }
    }, undefined, this.#abort.signal)
    if (status !== "failed") { this.#failures.delete(candidate.id); this.#seen.delete(candidate.id); return }
    const prior = this.#failures.get(candidate.id)
    const count = prior?.latest === candidate.latest ? prior.count + 1 : 1
    this.#failures.set(candidate.id, { latest: candidate.latest, count })
    // Bounded recovery without a busy loop. Exhaustion leaves the graph cursor
    // untouched for a later episode or restart to reconsider.
    if (count < 3 && !this.#abort.signal.aborted) this.#retry = setTimeout(() => {
      this.#retry = undefined
      this.#seen.delete(candidate.id)
      this.#wake()
    }, this.retryMs * count)
  }
}
