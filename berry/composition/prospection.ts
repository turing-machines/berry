import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { appendValue } from "../processor/invocation.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { Understanding } from "../world/understanding.ts"
import { answers, noul } from "./classification.ts"
import { argumentOf, IndependentExecution, routineOf, type ExecutionWorld } from "./execution.ts"

const VIA = "host:prospection"
type State = Readonly<{ revision: string | null; entries: Json; observations: readonly Record<string, Json>[]; event: Json; reply: string | null }>

/** A bounded view of actual outside inputs. Private computations and the
 * assistant's own words cannot manufacture a new trigger. */
class Observations {
  readonly memory: Memory
  #head: Address | undefined
  #items: Record<string, Json>[] = []
  reply: string | null = null
  constructor(memory: Memory) { this.memory = memory }

  at(head: Address): readonly Record<string, Json>[] {
    const added: Record<string, Json>[] = []
    let reply: string | undefined
    let cursor = head
    while (!this.#head?.equals(cursor)) {
      const event = readEvent(this.memory, cursor)
      if (event.kind === "origin") { this.#items = []; this.reply = null; break }
      if (event.kind === "frame") throw new Error("prospection requires the root line")
      if (event.kind === "return" && event.source !== "machine" && reply === undefined) reply = reference(cursor)
      if (event.kind === "input" && event.source !== "machine" && added.length < 8) {
        let text = "", complete = true
        for (const part of event.content) {
          if (part.kind === "text") text += part.text.slice(0, 4001) + "\n"
          else if (part.mediaType === "application/json" || part.mediaType.startsWith("text/")) {
            const bytes = this.memory.get(part.address)!.data()
            text += decodeUtf8(bytes.subarray(0, 8000), false) + "\n"
            if (bytes.length > 8000) complete = false
          } else complete = false
          if (text.length > 4000) { complete = false; break }
        }
        added.push({ source: reference(cursor), via: event.origin?.via ?? "unspecified", from: event.origin?.from ?? "unspecified", text: text.slice(0, 4000), complete })
      }
      cursor = event.predecessor
    }
    this.memory.get(cursor)
    this.#items = [...this.#items, ...added.reverse()].slice(-8)
    if (reply !== undefined) this.reply = reply
    this.#head = head
    return this.#items
  }
}

/** Event-driven policy over ordinary graph executions. The graph holds both
 * decisions and delivery; this owner only serializes their disposable work. */
export class Prospection {
  readonly memory: Memory
  readonly world: () => ExecutionWorld
  readonly understanding: Understanding
  readonly targets: Readonly<{ signal: Address; consider: Address }> | undefined
  readonly logger: Logger | undefined
  readonly timeoutMs: number
  readonly considerationMs: number
  readonly #observations: Observations
  readonly #records: RecordedValues
  readonly #abort = new AbortController()
  #unsubscribe: (() => void) | undefined
  #running: Promise<void> | undefined
  #seen: string | undefined

  constructor(
    memory: Memory,
    world: () => ExecutionWorld,
    understanding: Understanding,
    targets: Readonly<{ signal: Address; consider: Address }> | undefined,
    logger?: Logger,
    timeoutMs = 8000,
    considerationMs = 60_000,
  ) {
    for (const bound of [timeoutMs, considerationMs]) if (!Number.isSafeInteger(bound) || bound < 1 || bound > 2_147_483_647) throw new Error("prospection waits must have positive timer bounds")
    this.memory = memory
    this.world = world
    this.understanding = understanding
    this.targets = targets
    this.logger = logger
    this.timeoutMs = timeoutMs
    this.considerationMs = considerationMs
    this.#observations = new Observations(memory)
    this.#records = new RecordedValues(memory, VIA)
  }

  get busy(): boolean { return this.#running !== undefined }

  start(): void {
    if (this.targets === undefined || this.#unsubscribe !== undefined || this.#abort.signal.aborted) return
    this.#unsubscribe = this.world().subscribe(() => this.#wake())
    this.#wake()
  }

  async close(): Promise<void> {
    this.#unsubscribe?.()
    this.#abort.abort(new Error("prospection closed"))
    await this.#running
  }

  #state(head = this.world().head) {
    const current = this.understanding.read(head), observations = this.#observations.at(head)
    return { ...current, observations, event: observations.at(-1)?.source ?? null, reply: this.#observations.reply }
  }

  #wake(): void {
    if (this.#running !== undefined || this.#abort.signal.aborted) return
    // Let the current conversation finish first: its answer may already help.
    if (this.world().sessions()[0]?.status !== "terminal") { this.#seen = undefined; return }
    const state = this.#state(), signature = `${state.revision}:${state.event}:${state.reply}`
    if (this.#seen === signature) return
    this.#seen = signature
    this.#running = Promise.resolve().then(() => this.#check(state)).catch(error => {
      if (!this.#abort.signal.aborted) this.logger?.warn("prospection.failed", { error: errorMessage(error) })
    }).finally(() => { this.#running = undefined; this.#wake() })
  }

  #current(state: State, head = this.world().head): boolean {
    const current = this.#state(head)
    return current.revision === state.revision && current.event === state.event && current.reply === state.reply && this.world().sessions()[0]?.status === "terminal"
  }

  async #check(state: State): Promise<void> {
    if (state.event === null || !isJsonObject(state.entries)) return
    if ([...this.#records.at(this.world().head).values()].some(record => record.value.offeredEvent === state.event)) return
    for (const [key, entry] of Object.entries(state.entries)) {
      this.#abort.signal.throwIfAborted()
      if (!this.#current(state)) return
      if (!isJsonObject(entry) || entry.kind !== "intention" || entry.status !== "active") continue
      const version = reference(appendValue(this.memory, entry))
      const prior = this.#records.at(this.world().head).get(key)?.value
      if (prior?.version === version && (prior.status === "offered" || prior.event === state.event && prior.snapshot === state.revision)) continue
      const argument = { key, version, snapshot: state.revision, event: state.event, intention: entry, observations: [...state.observations] }
      const id = reference(appendValue(this.memory, argument))
      let status = "failed", classification: string | null = null, consideration: string | null = null, proposal: Json = null
      try {
        const execution = await this.#execute(this.targets!.signal, { id, ...argument }, this.timeoutMs)
        classification = reference(execution.sessid)
        const decision = answers(execution, value => {
          const due = noul(value, "due"), invalidated = noul(value, "invalidated")
          return due === undefined || invalidated === undefined ? undefined : { due, invalidated }
        })
        if (!this.#current(state)) return
        if (decision !== undefined) {
          status = "waiting"
          if (decision.invalidated >= 0.8 || decision.due >= 0.8 && decision.invalidated < 0.5) {
            const reviewId = reference(appendValue(this.memory, { check: id, reply: state.reply }))
            const considered = await this.#execute(this.targets!.consider, { id: reviewId, ...argument, classification, head: reference(this.world().head), signal: decision }, this.considerationMs)
            consideration = reference(considered.sessid)
            const result = considered.ending()?.data
            if (!isJsonObject(result) || typeof result.offer !== "boolean") status = "failed"
            else { status = result.offer && typeof result.proposal === "string" && result.proposal.trim() ? "offered" : "deferred"; proposal = result }
          }
        }
      } catch (error) {
        this.#abort.signal.throwIfAborted()
        this.logger?.warn("prospection.check.failed", { key, error: errorMessage(error) })
      }
      // Cancellation, correction and newer evidence win over any late model result.
      await this.world().publish(VIA, head => {
        if (!this.#current(state, head)) return undefined
        const latest = this.#records.at(head).get(key)?.value
        if (latest?.version === version && latest.status === "offered") return undefined
        if (status === "offered" && [...this.#records.at(head).values()].some(record => record.value.offeredEvent === state.event)) return undefined
        return { value: appendValue(this.memory, { id: key, version, snapshot: state.revision, event: state.event, status, classification, consideration, proposal, offeredEvent: status === "offered" ? state.event : latest?.offeredEvent ?? null }), ...(status === "offered" ? { wake: true as const } : {}) }
      }, undefined, this.#abort.signal)
      if (status === "offered") return
    }
  }

  async #execute(target: Address, argument: Record<string, Json>, timeoutMs: number): Promise<IndependentExecution> {
    this.#abort.signal.throwIfAborted()
    const existing = this.world().sessions().slice(1).find(session => routineOf(this.memory, session.sessid)?.target.equals(target) && argumentOf(this.memory, session.sessid).id === argument.id)
    const sessid = existing?.sessid ?? await this.world().launch(target, appendValue(this.memory, argument))
    const execution = new IndependentExecution(this.memory, this.world, sessid)
    try { await execution.ended(timeoutMs, this.#abort.signal); this.#abort.signal.throwIfAborted(); return execution }
    catch (error) { void execution.interrupt().catch(() => undefined); throw error }
  }
}
