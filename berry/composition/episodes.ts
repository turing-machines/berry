import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { parseReference, reference } from "../processor/references.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { World } from "../world/world.ts"
import { routineOf } from "./execution.ts"
import { CAPTURE_SOURCE } from "./recorders.ts"
import { lineTimeline, recordingTimeline, segment, type Episode, type LineTimeline, type RecordingTimeline, type Timed } from "./reflection-evidence.ts"

export type TimedAt = Timed & Readonly<{ at: number }>

/** Quiet that closes an episode by default: long enough for a pause to think, short of a new sitting. */
export const EPISODE_QUIET_MS = 10 * 60_000

/** The person's interaction with the machine, whatever the channel: the chat, a call, a captured recording. An
 * episode is a stretch of it that quiet on every channel at once has closed; what happened inside does not decide
 * where it ends. Time is the machine's own, read from the record (admission observations, a recording's start), so
 * a hosted, desktop or self-hosted machine cuts the same episodes. This is a projection: it holds no state of its own
 * beyond disposable caches, and its readers keep their own watermarks as graph data. Each channel is read as it
 * grows, back to what was already read, so a read costs what the record gained since the last one. */
export class Episodes {
  readonly #memory: Memory
  readonly #world: () => World
  readonly #accepts: (target: Address) => "chat" | "voice" | undefined
  readonly #recordings: RecordedValues
  readonly #logger: Logger | undefined
  readonly quietMs: number
  readonly now: () => number
  /** A session's routine is fixed at its origin; each read otherwise reread every origin the machine ever held. */
  readonly #kinds = new Map<string, "chat" | "voice" | null>()
  /** Ended lines that may still hold passages a reader has not settled, with the instant of their latest passage.
   * Live lines are listed on every read; the whole record is listed once per process; `release` lets them go. */
  readonly #tracked = new Map<string, { sessid: Address; ended: boolean; last: number | undefined }>()
  #listedEnded = false
  /** Each channel's timeline: a conversation line by its identity, a recording by its id with the metadata it began with. */
  readonly #lines = new Map<string, LineTimeline>()
  readonly #recorded = new Map<string, Readonly<{ metadata: Json | undefined; timeline: RecordingTimeline | undefined }>>()
  /** The last merged timeline and the channel reads it was merged from: nothing changed, nothing is merged again. */
  #merged: Readonly<{ after: number; parts: readonly (readonly Timed[])[]; timeline: readonly TimedAt[] }> | undefined
  #segmented: Readonly<{ timeline: readonly TimedAt[]; episodes: readonly Episode[] }> | undefined

  constructor(memory: Memory, world: () => World, accepts: (target: Address) => "chat" | "voice" | undefined,
    options: Readonly<{ quietMs: number; now?: () => number; logger?: Logger }>) {
    if (!Number.isSafeInteger(options.quietMs) || options.quietMs < 1 || options.quietMs > 2_147_483_647) throw new Error("episode quiet must fit a positive timer bound")
    this.#memory = memory
    this.#world = world
    this.#accepts = accepts
    this.#recordings = new RecordedValues(memory, "host:recordings")
    this.#logger = options.logger
    this.quietMs = options.quietMs
    this.now = options.now ?? Date.now
  }

  /** Every channel's passages newer than `after`, oldest first. A passage the record has not timed yet is the newest. */
  timeline(after: number): readonly TimedAt[] {
    const now = this.now(), world = this.#world()
    const parts: (readonly Timed[])[] = []
    const sessions = world.sessions({ ended: !this.#listedEnded })
    this.#listedEnded = true
    const listed = new Set(sessions.map(session => session.sessid.toString()))
    for (const [key, held] of this.#tracked) if (!listed.has(key)) {
      const state = world.execution(held.sessid)
      if (state === undefined) { this.#tracked.delete(key); this.#lines.delete(key); continue }
      sessions.push({ sessid: held.sessid, head: state.registers.head, status: state.status, busy: false })
    }
    for (const session of sessions) {
      const id = session.sessid.toString()
      let kind = this.#kinds.get(id)
      if (kind === undefined) {
        const target = routineOf(this.#memory, session.sessid)?.target
        this.#kinds.set(id, kind = (target === undefined ? undefined : this.#accepts(target)) ?? null)
      }
      if (kind === null) continue
      let line = this.#lines.get(id)
      if (line === undefined) this.#lines.set(id, line = lineTimeline(this.#memory, kind === "voice"))
      const read = line.read(session.head, after)
      // A backlog longer than the scan is skipped with a warning rather than blocking every reader forever.
      if (read.skipped) this.#logger?.warn("episodes.backlog.skipped", { line: reference(session.sessid), after })
      const prior = this.#tracked.get(id)
      const last = read.passages.reduce<number | undefined>((latest, timed) => timed.at === undefined ? now : Math.max(latest ?? timed.at, timed.at), prior?.last)
      this.#tracked.set(id, { sessid: session.sessid, ended: session.status === "terminal" && id !== sessions[0]?.sessid.toString(), last })
      parts.push(read.passages)
    }
    for (const [id, item] of this.#recordings.at(world.head)) {
      let held = this.#recorded.get(id)
      if (held === undefined || held.metadata !== item.value["metadata"]) {
        const metadata = typeof item.value["metadata"] === "string" ? decodeJson(this.#memory.get(parseReference(item.value["metadata"], "recording metadata"))!.data()) : undefined
        // Captured sound is the person's interaction; material a model stores in a recording is not.
        const captured = isJsonObject(metadata) && metadata["source"] === CAPTURE_SOURCE
        this.#recorded.set(id, held = { metadata: item.value["metadata"], timeline: captured ? recordingTimeline(this.#memory, metadata) : undefined })
      }
      const tail = item.value["tail"]
      if (held.timeline === undefined || typeof tail !== "string") continue
      parts.push(held.timeline.read(tail, after).passages)
    }
    const merged = this.#merged
    if (merged?.after === after && merged.parts.length === parts.length && merged.parts.every((part, index) => part === parts[index])) return merged.timeline
    const untimed = parts.some(part => part.some(timed => timed.at === undefined))
    const timeline = parts.flat().map((timed, index) => ({ timed: { ...timed, at: timed.at ?? now }, index }))
      .sort((a, b) => a.timed.at - b.timed.at || a.index - b.index).map(held => held.timed)
    // An untimed passage stands at the instant it is read, so a timeline holding one is merged again at every read.
    this.#merged = untimed ? undefined : { after, parts, timeline }
    return timeline
  }

  /** The reader has settled everything through `through`: ended lines with nothing newer are no longer followed, and
   * what every channel holds at or before it is let go. */
  release(through: number): void {
    for (const [id, held] of this.#tracked) if (held.ended && (held.last === undefined || held.last <= through)) {
      this.#tracked.delete(id); this.#lines.delete(id)
    }
    for (const line of this.#lines.values()) line.settle(through)
    for (const held of this.#recorded.values()) held.timeline?.settle(through)
  }

  /** The episodes newer than `after` that quiet has closed, and when the open one closes if nothing more happens. */
  closed(after: number): Readonly<{ episodes: readonly Episode[]; closes?: number }> {
    const timeline = this.timeline(after)
    if (this.#segmented?.timeline !== timeline) this.#segmented = { timeline, episodes: segment(timeline, this.quietMs) }
    const episodes = this.#segmented.episodes
    const last = episodes.at(-1)
    if (last === undefined) return { episodes: [] }
    return this.now() - last.to > this.quietMs ? { episodes } : { episodes: episodes.slice(0, -1), closes: last.to + this.quietMs }
  }
}
