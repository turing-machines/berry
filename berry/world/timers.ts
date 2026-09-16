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

export const TIMER_DEFINITION: ToolDefinition = {
  name: "timer",
  description: "Persist a one-shot obligation. set takes an ISO timestamp with timezone and action: input {to: root or computation reference, value, wake?: false}, launch {tool: routine reference, args}, or invoke {tool: connected tool reference, args}. Fires no earlier than at while the host is online; overdue work resumes after restart. cancel takes id; list returns pending timers. A launched routine is independent; invoke waits until the machine is idle. Cancellation cannot undo a fired action.",
  parameters: { type: "object", additionalProperties: false, required: ["op"], properties: {
    op: { enum: ["set", "cancel", "list"] }, at: { type: "string" }, id: { type: "string", pattern: REFERENCE_PATTERN }, action: { type: "object" },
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
    exactArguments(args, ["op", "at", "action"])
    if (args.op !== "set" || typeof args.at !== "string") throw new Error("timer requires set, cancel or list")
    appendValue(memory, args.action!, "timer.action", (value, path) => { argumentEdge(memory, invocation.argument, value, path) })
    return this.set(args.at, args.action!, invocation, signal)
  }

  async set(at: string, actionValue: Json, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(at) || !Number.isFinite(Date.parse(at))) throw new Error("timer.at requires an ISO timestamp with timezone")
    if (Number(at.slice(11, 13)) > 23 || new Date(`${at.slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== at.slice(0, 10)) throw new Error("timer.at requires a valid calendar date and time")
    at = new Date(Date.parse(at)).toISOString()
    boundedValue(actionValue, this.#limits.valueBytes)
    const action = jsonObject(decodeJson(this.#memory.get(appendValue(this.#memory, actionValue))!.data()), "timer.action")
    boundedValue(action, this.#limits.valueBytes)
    if (action.kind === "input") {
      exactArguments(action, ["kind", "to", "value"], ["wake"])
      if (action.to !== "root") parseReference(action.to, "timer.action.to")
      if (action.wake !== undefined && action.wake !== false) throw new Error("timer input wake must be false or absent")
    } else if (action.kind === "launch" || action.kind === "invoke") {
      exactArguments(action, ["kind", "tool", "args"])
      const target = parseReference(action.tool, "timer.action.tool")
      if (action.kind === "launch") readContextDescriptor(this.#memory, target)
    } else throw new Error("timer.action requires input, launch or invoke")
    const result = await this.#world().publish(VIA, head => {
      if ([...this.#records.at(head).values()].filter(item => item.value.status === "pending").length >= this.#limits.entries) throw new Error(`at most ${this.#limits.entries} timers may be pending`)
      const id = appendValue(this.#memory, { createdFrom: reference(head), at, action })
      return { value: appendValue(this.#memory, { id: reference(id), at, action, status: "pending" }) }
    }, invocation, signal)
    return result!.value
  }

  async cancel(id: string, invocation?: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const result = await this.#world().publish(VIA, head => {
      const item = this.#records.at(head).get(id)
      if (!item) throw new Error("timer does not belong to this machine")
      return { value: item.value.status === "pending" ? appendValue(this.#memory, { ...item.value, status: "cancelled" }) : item.address }
    }, invocation, signal)
    return result!.value
  }

  /** Recheck due time and cancellation inside the writer, not at the clock callback. */
  async fire(id: string): Promise<void> {
    try {
      await this.#world().publish(VIA, head => {
        const item = this.#records.at(head).get(id)
        if (!item || item.value.status !== "pending" || Date.parse(item.value.at as string) > this.#clock.now()) return undefined
        const action = jsonObject(item.value.action, "timer action")
        let effect: HostEffect
        if (action.kind === "input") effect = {
          kind: "input", to: action.to === "root" ? this.#world().sessions()[0]!.sessid : parseReference(action.to, "timer recipient"),
          content: [{ kind: "data", address: appendValue(this.#memory, action.value!), mediaType: "application/json" }],
          options: { source: "machine", origin: { via: "timer", from: id }, ...(action.wake === false ? { wake: false } : {}) },
        }
        else effect = { kind: action.kind as "launch" | "invoke", target: parseReference(action.tool, "timer target"), argument: appendValue(this.#memory, action.args!) }
        return { value: appendValue(this.#memory, { ...item.value, status: "fired", firedAt: new Date(this.#clock.now()).toISOString() }), effect }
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
