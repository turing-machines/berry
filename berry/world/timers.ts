import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { reference, parseReference } from "../processor/references.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { errorMessage } from "../utils/errors.cjs"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import { observeSafely } from "../utils/observation.ts"
import { boundedValue, RecordedValues, retentionLimits, type RetentionLimits } from "./recorded-values.ts"
import type { World, HostEffect } from "./world.ts"

/** What a timer does at its time. A reminder for the person and a wake for the model are two kinds, told apart by
 * the one who sets it: `say` is its stored words, which the host publishes at that time as Berry's own, no generation
 * between the clock and the person; `input` is a message for a computation, which wakes it to work. One kind served
 * both until 2026-09-20 (phone tape 2026-09-19T22:54–23:11Z: "ping me in 3 minutes" was set as an input of words for
 * the person, the feed hides a machine's input, and a generation paraphrased it 15.6 s late for 35 019 input tokens). */
export type TimerAction =
  | Readonly<{ kind: "say"; words: string }>
  | Readonly<{ kind: "input"; to: string; value: Json; wake?: false }>
  | Readonly<{ kind: "launch" | "invoke"; tool: string; args: Json }>

const FIELDS = {
  words: { type: "string", minLength: 1, description: "say: the reminder as the person reads it at that time, in their language, complete on its own" },
  to: { anyOf: [{ const: "root" }, { type: "string", pattern: REFERENCE_PATTERN }], default: "root", description: "input: root (the default) or a visible sha256: computation reference" },
  value: { description: "input: the message to deliver, text or JSON" },
  wake: { type: "boolean", enum: [false], description: "input: false keeps the delivery as background evidence that wakes nothing" },
  tool: { type: "string", pattern: REFERENCE_PATTERN, description: "launch: a routine reference; invoke: a connected tool reference" },
  args: { description: "launch or invoke: the routine's or tool's argument" },
} as const satisfies Readonly<Record<string, Json>>
type Field = keyof typeof FIELDS
const variant = (kind: string, required: readonly Field[], optional: readonly Field[] = []): Json => ({
  type: "object", additionalProperties: false, required: ["kind", ...required],
  properties: { kind: { const: kind }, ...Object.fromEntries([...required, ...optional].map(field => [field, FIELDS[field]])) },
})

/** The shape is spelled out, property by property, because a bare object left the model guessing (desktop
 * 2026-09-16: five calls in wrapper forms such as {input: {...}} and with a made-up recipient before one stood). The
 * action is a union by `kind`, each kind closed over its own fields, so the one admission refuses `args` beside an
 * input and fills `to`, and this tool checks no field again (phone tape 2026-09-19T22:54–23:11Z: the flat action let
 * {kind:"input", args} through the door, the tool's own check caught it a generation later, and its refusal listed
 * `to` as received because the default had been filled before the check). The flat `properties` stay beside the
 * union for the providers whose grammar cannot say one: they read the fields, the union is the law. */
export const TIMER_DEFINITION: ToolDefinition = {
  name: "timer",
  description: "Persist one obligation for a later time. A reminder for the person is say: {op:\"set\", at:\"2026-09-17T09:00:00+03:00\", action:{kind:\"say\", words:\"Time to water the ferns.\"}}: at that time the machine itself shows the words to the person as Berry's message, with a notification, and no model runs: use it whenever what is due is words for the person (remind me, ping me, tell me at). action:{kind:\"input\", value:\"Check whether the export finished and report\"} is for work due then: it delivers the value to the root conversation as a new message that wakes the model to act on it (to: a visible computation reference instead of the root; wake:false keeps it as background evidence). action:{kind:\"launch\", tool:<routine reference>, args:<its argument>} starts an independent routine; action:{kind:\"invoke\", tool:<connected tool reference>, args:<its argument>} runs a tool once the machine is idle. Fires no earlier than at while the host is online; overdue work resumes after restart; cancel cannot undo a fired action. cancel: {op:\"cancel\", id:<the id set returned>}. list: {op:\"list\"}.",
  parameters: { type: "object", additionalProperties: false, required: ["op"], properties: {
    op: { enum: ["set", "cancel", "list"] },
    at: { type: "string", description: "ISO 8601 time with a timezone offset or Z; for set" },
    id: { type: "string", pattern: REFERENCE_PATTERN, description: "the id a set returned; for cancel only" },
    action: { type: "object", required: ["kind"], properties: { kind: { enum: ["say", "input", "launch", "invoke"] }, ...FIELDS },
      oneOf: [variant("say", ["words"]), variant("input", ["value", "to"], ["wake"]), variant("launch", ["tool", "args"]), variant("invoke", ["tool", "args"])] },
  } },
}

export type TimerClock = Readonly<{
  now: () => number
  later: (callback: () => void, milliseconds: number) => () => void
  fault?: (error: unknown) => void
}>
const VIA = "host:timers"

/** The clock only requests admission. Pending obligations and outcomes are a
 * projection of recorded values, including after the clock owner disappears. */
export class Timers implements Tool {
  readonly definition = TIMER_DEFINITION
  readonly #memory: Memory
  readonly #world: () => World
  readonly #clock: TimerClock
  readonly #fault: ((error: unknown) => void) | undefined
  readonly #records: RecordedValues
  readonly #limits: RetentionLimits
  #unsubscribe: (() => void) | undefined
  #cancel: (() => void) | undefined
  #firing: Promise<void> | undefined
  #closed = true

  constructor(memory: Memory, world: () => World, clock: TimerClock, limits: RetentionLimits) {
    this.#memory = memory; this.#world = world; this.#clock = clock
    this.#fault = observeSafely(clock.fault)
    this.#records = new RecordedValues(memory, VIA)
    this.#limits = retentionLimits(limits)
  }

  pending(): readonly Readonly<{ id: string; at: string }>[] {
    return [...this.#records.at(this.#world().head).values()].filter(item => item.value.status === "pending")
      .map(item => ({ id: item.value.id as string, at: item.value.at as string }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
  }

  start(): void {
    if (!this.#closed) return
    this.#closed = false
    this.#unsubscribe = this.#world().subscribe(() => this.#refresh())
    this.#refresh()
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#unsubscribe?.(); this.#unsubscribe = undefined
    this.#cancel?.(); this.#cancel = undefined
    await this.#firing
  }

  #refresh(retry = false): void {
    this.#cancel?.(); this.#cancel = undefined
    if (this.#closed || this.#firing !== undefined) return
    let next: ReturnType<Timers["pending"]>[number] | undefined
    try { next = this.pending()[0] } catch (error) { this.#fault?.(error); return }
    if (next === undefined) return
    const remaining = Math.max(0, Date.parse(next.at) - this.#clock.now())
    this.#cancel = this.#clock.later(() => {
      this.#cancel = undefined
      if (this.#closed) return
      this.#firing = this.#due().catch(error => { this.#fault?.(error) }).finally(() => {
        this.#firing = undefined
        this.#refresh(true)
      })
    }, Math.min(60_000, Math.max(retry ? 1000 : 0, remaining)))
  }

  async #due(): Promise<void> {
    for (const item of this.pending()) {
      if (this.#closed || Date.parse(item.at) > this.#clock.now()) break
      // A busy invoke must not block a later input that releases a waiting call.
      await this.fire(item.id).catch(error => { this.#fault?.(error) })
    }
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    if (args.op === "list") {
      exactArguments(args, ["op"])
      return appendValue(memory, { timers: this.pending() })
    }
    if (args.op === "cancel") {
      exactArguments(args, ["op", "id"])
      return this.cancel(reference(argumentEdge(memory, invocation.argument, args.id, "timer.id")), invocation, signal)
    }
    if (args.op !== "set") throw new Error("timer requires set, cancel or list")
    if (args.id !== undefined) throw new Error("set takes no id: the id is what set returns; give it to cancel")
    exactArguments(args, ["op", "at", "action"])
    appendValue(memory, args.action!, "timer.action", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
    // The admission read the action against its union and filled `to`: what stands here is one of its kinds.
    return this.set(args.at as string, args.action as TimerAction, invocation, signal)
  }

  async set(at: string, given: TimerAction, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at))) throw new Error("timer.at requires an ISO timestamp with timezone")
    if (Number(at.slice(11, 13)) > 23 || new Date(`${at.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== at.slice(0, 10)) throw new Error("timer.at requires a valid calendar date and time")
    at = new Date(Date.parse(at)).toISOString()
    boundedValue(given, this.#limits.valueBytes)
    // The value as it stood at admission: a caller's later change to its object is no change to the obligation.
    const action = jsonObject(decodeJson(this.#memory.get(appendValue(this.#memory, given))!.data()), "timer.action")
    if (action.kind === "launch") readContextDescriptor(this.#memory, parseReference(action.tool, "timer.action.tool"))
    const result = await this.#world().publish(VIA, head => {
      if ([...this.#records.at(head).values()].filter(item => item.value.status === "pending").length >= this.#limits.entries) throw new Error(`at most ${this.#limits.entries} timers may be pending`)
      const id = appendValue(this.#memory, { occurrence: head.toString(), at, action })
      return { value: appendValue(this.#memory, { id: reference(id), at, action, status: "pending" }) }
    }, invocation, signal)
    return result!.value
  }

  /** A timer no longer pending has nothing to cancel: the answer is its record as it stands and nothing is published,
   * since a fired reminder published again would stand in the person's feed again. */
  async cancel(id: string, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    let settled: Address | undefined
    try {
      const result = await this.#world().publish(VIA, head => {
        const item = this.#records.at(head).get(id)
        if (!item) throw new Error("timer does not belong to this machine")
        if (item.value.status !== "pending") { settled = item.address; return undefined }
        return { value: appendValue(this.#memory, { ...item.value, status: "cancelled" }) }
      }, invocation, signal)
      return result?.value ?? settled!
    } catch (error) {
      // An invoked publication must carry a receipt; with nothing to publish the record itself is the tool's answer.
      if (settled !== undefined) return settled
      throw error
    }
  }

  /** Recheck due time and cancellation inside the writer, not at the clock callback. */
  async fire(id: string): Promise<void> {
    try {
      await this.#world().publish(VIA, head => {
        const item = this.#records.at(head).get(id)
        if (!item || item.value.status !== "pending" || Date.parse(item.value.at as string) > this.#clock.now()) return undefined
        const action = jsonObject(item.value.action, "timer action")
        // A reminder is the fired record itself: its words stand on the root line by this one publication, and the
        // conversation reads them as Berry's own, as it reads a session's ending; nothing wakes and nothing generates.
        let effect: HostEffect | undefined
        if (action.kind === "say") effect = undefined
        else if (action.kind === "input") effect = {
          kind: "input", to: action.to === "root" ? this.#world().sessions()[0]!.sessid : parseReference(action.to, "timer recipient"),
          content: [{ kind: "data", address: appendValue(this.#memory, action.value!), mediaType: "application/json" }],
          options: { source: "machine", origin: { via: "timer", from: id }, ...(action.wake === false ? { wake: false } : {}) },
        }
        else effect = { kind: action.kind as "launch" | "invoke", target: parseReference(action.tool, "timer target"), argument: appendValue(this.#memory, action.args!) }
        return { value: appendValue(this.#memory, { ...item.value, status: "fired", firedAt: new Date(this.#clock.now()).toISOString() }), ...(effect === undefined ? {} : { effect }) }
      })
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === "effect_busy" || code === "machine_updating") return
      // Closed destinations are a terminal delivery outcome. Storage failures
      // and malformed execution remain faults, never a fabricated successful fire.
      if (code !== "computation_closed") throw error
      await this.#world().publish(VIA, head => {
        const item = this.#records.at(head).get(id)
        return item?.value.status === "pending" ? { value: appendValue(this.#memory, { ...item.value, status: "failed", error: errorMessage(error) }) } : undefined
      })
    }
  }
}
