import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { World } from "../world/world.ts"
import type { SessionEnding, SummaryRequest } from "./media-sessions.ts"

export type { SessionEnding, SummaryRequest } from "./media-sessions.ts"

/** The via of the host's summary publications on the root line: what the feed shows as Berry's own words. */
export const SUMMARIES_VIA = "host:summaries"
export type SummaryRoutine = "recording-summary" | "call-summary"
const SUMMARY_ROUTINES: readonly string[] = ["recording-summary", "call-summary"]

/** How much transcript the routine's argument carries. A longer one is cut, and the argument names where the unread
 * part begins; the timer's retained value bounds the whole action above this. */
export const TRANSCRIPT_BYTES = 48 * 1024

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds))
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole % 3600 / 60), rest = whole % 60
  return `${hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(rest).padStart(2, "0")}`
}

/** One transcript line the way every media session spells it and the routines read it: an offset from the start
 * when the capture has a clock, who spoke, their words on one line. */
export const spokenLine = (who: string, text: string, offsetSeconds?: number): string =>
  `${offsetSeconds === undefined ? "" : `${clock(offsetSeconds)} `}${who}: ${text.replace(/\s+/g, " ").trim()}`

/** A span the machine heard but could not transcribe, with its reason. */
export const unheardLine = (reason: string, fromSeconds: number, toSeconds: number): string =>
  `${clock(Math.floor(fromSeconds))}–${clock(Math.ceil(toSeconds))} [not heard: ${reason}]`

/** The transcript the argument carries: the first lines up to the budget, and where the unread part begins. */
export const clipTranscript = (lines: readonly string[], bytes = TRANSCRIPT_BYTES): Readonly<{ transcript: readonly string[]; unread?: string }> => {
  let used = 0
  for (const [at, line] of lines.entries()) {
    used += Buffer.byteLength(line) + 4
    if (used > bytes) return { transcript: lines.slice(0, at), unread: `line ${at + 1} of ${lines.length}, ${line.slice(0, 48)}` }
  }
  return { transcript: lines }
}

/** A finished call's line as transcript lines, oldest first: the person's own inputs and Berry's spoken replies. The
 * setup argument at the origin is quoted earlier conversation, and the machine's own events are not speech. */
export const lineTranscript = (memory: Memory, head: Address, who: Readonly<{ user: string; assistant: string }> = { user: "you", assistant: "Berry" }): string[] => {
  const lines: string[] = []
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < 16_384; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") break
    const parts = event.kind === "input" && event.source !== "machine" ? event.content : event.kind === "output" && event.source !== "machine" ? event.items : []
    const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ")
    // A voice the call's owner judged: someone else's words are someone's, a voice it could not tell is unknown.
    const speaker = event.kind === "input" ? event.origin?.speaker : undefined
    if (text.trim() !== "") lines.push(spokenLine(event.kind !== "input" ? who.assistant : speaker === "other" ? "someone" : speaker === "unknown" ? "unknown voice" : who.user, text))
    cursor = "predecessor" in event ? event.predecessor : undefined
  }
  return lines.reverse()
}

/** The words a returned computation ended with, or nothing when it ended without any. */
const returnedText = (memory: Memory, head: Address): string | undefined => {
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < 256; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "return") {
      const block = memory.get(event.value)
      if (block === undefined) return undefined
      try {
        const text = decodeContent(block).flatMap(part => part.kind === "text" ? [part.text] : []).join("\n").trim()
        return text === "" ? undefined : text
      } catch { return undefined }
    }
    if (event.kind === "origin" || event.kind === "frame") return undefined
    cursor = "predecessor" in event ? event.predecessor : undefined
  }
  return undefined
}

type SummaryWorld = Pick<World, "head" | "read" | "sessions" | "publish" | "subscribe" | "launch">

/** The chain every media session ends in: the session closes with words in it, a session of the kind's summary
 * routine is launched on what it left, with the transcript in its argument, and when that session returns, its words
 * come back to the parent line as the host's publication, which the feed shows as Berry's message, notices carry,
 * and the root reads as evidence that wakes nothing. The root line is never occupied: no invocation stands on it and
 * no generation of the root waits. The routines are the seed's, found by name where the root stands now; the host
 * holds no word of what they say, and the routine's session is the host's own, no chip and no listing for it. */
export class Summaries {
  readonly #memory: Memory
  readonly #world: () => SummaryWorld
  readonly #root: () => Address | undefined
  readonly #logger: Logger | undefined
  readonly #now: () => string
  readonly #records: RecordedValues
  #delivering: Promise<void> = Promise.resolve()
  #unsubscribe: (() => void) | undefined

  constructor(memory: Memory, world: () => SummaryWorld, root: () => Address | undefined, logger?: Logger, now: () => string = () => new Date().toISOString()) {
    this.#memory = memory
    this.#world = world
    this.#root = root
    this.#logger = logger
    this.#now = now
    this.#records = new RecordedValues(memory, SUMMARIES_VIA)
  }

  /** What a kind of media session asks for at its end: the routine's own session, launched on what the session left. */
  of(routine: SummaryRoutine): SummaryRequest {
    return async ({ source, link, transcript, began, named = {} }: SessionEnding) => {
      const target = this.routine(routine)
      if (target === undefined) { this.#logger?.warn("summary.unavailable", { routine, source: source.toString() }); return }
      const clipped = clipTranscript(transcript)
      const argument = appendValue(this.#memory, {
        ...named, source: reference(source), link, ...(began === undefined ? {} : { began }),
        transcript: [...clipped.transcript], ...(clipped.unread === undefined ? {} : { unread: clipped.unread }),
      })
      try { await this.#world().launch(target, argument) }
      catch (error) { this.#logger?.warn("summary.launch", { routine, source: source.toString(), error: errorMessage(error) }); return }
      this.#logger?.info("summary.launched", { routine, source: source.toString(), lines: clipped.transcript.length })
    }
  }

  /** A routine by its name among the root's descriptors: its tools, the skills its text names, and theirs. */
  routine(name: string): Address | undefined {
    const root = this.#root()
    if (root === undefined) return undefined
    const seen = new Set<string>()
    const pending = [root]
    while (pending.length) {
      const address = pending.shift()!
      if (seen.has(address.toString())) continue
      seen.add(address.toString())
      const descriptor = contextDescriptorAt(this.#memory, address)
      if (descriptor === undefined) continue
      if (descriptor.name === name && !address.equals(root)) return address
      pending.push(...descriptor.tools, ...(this.#memory.get(descriptor.system)?.edges ?? []))
    }
    return undefined
  }

  /** Whether a computation launched on this target is a summary routine: the host's own, its words delivered here. */
  owns(target: Address): boolean {
    const descriptor = contextDescriptorAt(this.#memory, target)
    return descriptor !== undefined && SUMMARY_ROUTINES.includes(descriptor.name)
  }

  /** Deliver what has returned, now and at every head the world commits, until stopped. */
  start(): void {
    this.stop()
    this.#unsubscribe = this.#world().subscribe(() => { this.#schedule() })
    this.#schedule()
  }

  stop(): void {
    this.#unsubscribe?.()
    this.#unsubscribe = undefined
  }

  #schedule(): void {
    this.#delivering = this.#delivering.then(() => this.deliver()).catch(error => { this.#logger?.warn("summary.deliver", { error: errorMessage(error) }) })
  }

  /** Every summary routine that has returned and was not delivered yet: its words go to the root line once. */
  async deliver(): Promise<void> {
    const world = this.#world()
    for (const session of world.sessions().slice(1)) {
      if (session.status !== "terminal") continue
      let origin
      try { origin = readEvent(this.#memory, session.sessid) } catch { continue }
      if (origin.kind !== "origin" || !this.owns(origin.target)) continue
      const id = session.sessid.toString()
      if (this.#records.at(world.head).has(id)) continue
      const routine = contextDescriptorAt(this.#memory, origin.target)!.name
      const text = returnedText(this.#memory, session.head)
      let source: string | undefined
      try {
        const args = decodeJson(this.#memory.get(origin.argument)!.data())
        if (isJsonObject(args) && typeof args["source"] === "string") source = args["source"]
      } catch { /* An argument that is no object names no source. */ }
      await world.publish(SUMMARIES_VIA, head => this.#records.at(head).has(id) ? undefined : {
        // The delivery's own clock: the feed shows when the words came, not when the next admission happened to be.
        value: appendValue(this.#memory, { id, routine, at: this.#now(), ...(source === undefined ? {} : { source }), ...(text === undefined ? { failed: true } : { text }) }),
      })
      if (text === undefined) this.#logger?.warn("summary.empty", { routine, session: id })
      else this.#logger?.info("summary.delivered", { routine, session: id, characters: text.length })
    }
  }
}
