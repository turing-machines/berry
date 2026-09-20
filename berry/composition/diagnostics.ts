import type { Logger, LogLevel } from "../utils/log.ts"
import type { MachineTrace } from "../machine.ts"
import type { MemoryTrace } from "../memory/memory.ts"
import type { ProcessorTrace } from "../processor/processor.ts"
import type { WorldTrace } from "../world/world.ts"
import type { ComputerTrace } from "../world/computer-tools.ts"

type Event = MemoryTrace | ProcessorTrace | WorldTrace | MachineTrace | ComputerTrace
type Timing = { count: number; totalMs: number; maxMs: number }

const level = (event: Event): LogLevel => {
  if (event.kind.endsWith(".fault")) return "fault"
  if (event.kind === "processor.rejection" || event.kind === "machine.invocation.failure") return "warn"
  if (event.kind === "machine.model.failed") return event.cancelled ? "info" : "warn"
  if (event.kind === "machine.model.end" && event.finishReason === "limit") return "warn"
  if (event.kind === "machine.compaction") return "info"
  if (event.kind === "machine.tool.end" && event.outcome === "failure") return "warn"
  // The decisions a session is explained by afterwards stand at info, one line each: a call's start and end, a
  // task's launch and where a request was routed, a return admitted, a message sent, a host publication (2026-09-20:
  // at info the log of a task that failed held its generations and nothing of what it called, asked or returned).
  // A recording's chunk is its sound arriving and no decision: a capture of ten minutes wrote a hundred lines that
  // said "open" and nothing else (2026-09-20T02:47Z). Its opening and its closing stay at info.
  if (event.kind === "machine.publication" && event.via === "host:recordings" && event.words === "open" && Number(event.facts["count"] ?? 0) > 0) return "debug"
  if (DECISIONS.has(event.kind)) return "info"
  if (event.kind.startsWith("world.") || event.kind.startsWith("machine.run.") || event.kind === "machine.start" || event.kind === "computer.files" || event.kind === "computer.shutdown") return "info"
  if (event.kind.startsWith("memory.") || event.kind.startsWith("machine.state.") || event.kind === "machine.wait" || event.kind === "machine.wake" || event.kind === "processor.context" || event.kind === "processor.select" || event.kind.startsWith("processor.step.")) return "trace"
  return "debug"
}

const DECISIONS: ReadonlySet<string> = new Set(["machine.tool.begin", "machine.tool.end", "machine.routing", "machine.launch", "machine.return", "machine.send", "machine.publication", "processor.return", "processor.branch"])
/** A log line holds a reason's head; the record and the trace hold it whole. */
const REASON_HEAD = 300
const logged = (event: Event): Event | (Event & { reasonChars: number }) => "reason" in event && typeof event.reason === "string" && event.reason.length > REASON_HEAD ? { ...event, reason: event.reason.slice(0, REASON_HEAD), reasonChars: event.reason.length } : event

/** Disposable measurements over public observations; never execution state. */
export class Diagnostics {
  readonly #logs: Readonly<Record<string, Logger>>
  readonly #now: () => number
  readonly #starts = new Map<string, number>()
  readonly #events: Record<string, number> = {}
  readonly #timings: Record<string, Timing> = {}

  constructor(log: Logger, now: () => number) {
    this.#logs = Object.fromEntries(["memory", "processor", "machine", "world", "computer"].map((name) => [name, log.channel(name)]))
    this.#now = now
  }

  readonly observe = (event: Event): void => {
    this.#events[event.kind] = (this.#events[event.kind] ?? 0) + 1
    let key: string | undefined
    let begin = false
    switch (event.kind) {
      case "machine.run.begin": key = "run"; begin = true; break
      case "machine.run.end": case "machine.run.cancelled": case "machine.fault": key = "run"; break
      case "machine.state.begin": key = `state:${event.head}`; begin = true; break
      case "machine.state.end": key = `state:${event.head}`; break
      case "machine.model": case "machine.model.end": case "machine.model.failed":
        key = `model:${event.head}`; begin = event.kind === "machine.model"; break
      case "machine.tool.begin": key = `tool:${event.request}:${event.slot}`; begin = true; break
      case "machine.tool.end": key = `tool:${event.request}:${event.slot}`; break
      case "machine.wait": key = `wait:${event.head}`; begin = true; break
      case "machine.wake": key = `wait:${event.head}`; break
      case "computer.launch": key = `process:${event.process}`; begin = true; break
      case "computer.exit": key = `process:${event.process}`; break
      case "processor.fork": key = `frame:${event.frame}`; begin = true; break
      case "processor.join": key = `frame:${event.frame}`; break
    }
    let ms: number | undefined
    if (key !== undefined) {
      const now = this.#now()
      if (begin) this.#starts.set(key, now)
      else {
        const started = this.#starts.get(key)
        this.#starts.delete(key)
        if (started !== undefined) {
          ms = Math.max(0, now - started)
          const timing = this.#timings[event.kind] ??= { count: 0, totalMs: 0, maxMs: 0 }
          timing.count += 1
          timing.totalMs += ms
          timing.maxMs = Math.max(timing.maxMs, ms)
        }
      }
    }
    if (key === "run" && !begin) this.#starts.clear()
    const log = this.#logs[event.kind.split(".")[0]!]
    log?.[level(event)](event.kind, () => ms === undefined ? logged(event) : { ...logged(event), ms })
  }

  summary(): Readonly<{ events: Readonly<Record<string, number>>; timings: Readonly<Record<string, Readonly<Timing>>> }> {
    return { events: { ...this.#events }, timings: Object.fromEntries(Object.entries(this.#timings).map(([kind, timing]) => [kind, { ...timing }])) }
  }
}
