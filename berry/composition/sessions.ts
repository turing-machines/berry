import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt, programClass } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import type { Logger } from "../utils/log.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import type { World } from "../world/world.ts"
import type { FloorHold } from "../world/floor.ts"
import { isCall } from "./floor.ts"

/** The via of the host's publications on the chat line for every session's ending: what the feed shows as Berry's
 * own words, a summary of a call or a recording, or the result of a task. */
export const SESSIONS_VIA = "host:sessions"

type SessionsWorld = Pick<World, "head" | "read" | "sessions" | "publish" | "subscribe" | "identityOf" | "acceptTo">
/** Whose endings are another owner's to report: a call's is its summary's, a summary's words are its report. */
export type SessionOwners = Readonly<{ summary(target: Address): boolean; call(target: Address): boolean }>

/** The words a returned computation ended with, or nothing when it ended without any. */
export const returnedText = (memory: Memory, head: Address): string | undefined => {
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

/** One law for every session's ending: the session returns, and its words reach the conversation that asked for it
 * and the chat line. A task launched from a call ends in words the call hears (an input on its line that wakes it) and
 * a line in the chat with a link to the task's own line; a task launched from the chat ends in that line alone; a
 * summary routine ends in its words on the chat line, as before. Every delivery is one publication, made once (the
 * publication is its own record; restart derives what was delivered from the line), and the chat line is never
 * occupied: no invocation stands on it and no generation of it waits. Sessions that another owner reports for (a call,
 * whose ending is its summary's) are left to that owner. */
export class Sessions {
  readonly #memory: Memory
  readonly #world: () => SessionsWorld
  readonly #owners: SessionOwners
  readonly #logger: Logger | undefined
  readonly #now: () => string
  readonly #floor: FloorHold | undefined
  readonly #records: RecordedValues
  #delivering: Promise<void> = Promise.resolve()
  #unsubscribe: (() => void) | undefined

  constructor(memory: Memory, world: () => SessionsWorld, owners: SessionOwners, logger?: Logger, now: () => string = () => new Date().toISOString(), floor?: FloorHold) {
    this.#memory = memory
    this.#world = world
    this.#owners = owners
    this.#logger = logger
    this.#now = now
    this.#floor = floor
    this.#records = new RecordedValues(memory, SESSIONS_VIA)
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
    this.#delivering = this.#delivering.then(() => this.deliver()).catch(error => { this.#logger?.warn("sessions.deliver", { error: errorMessage(error) }) })
  }

  /** Every session that has returned and was not delivered yet: its words go where they belong, once. */
  async deliver(): Promise<void> {
    const world = this.#world()
    const chat = world.sessions()[0]?.sessid
    if (chat === undefined) return
    for (const session of world.sessions().slice(1)) {
      if (session.status !== "terminal") continue
      let origin
      try { origin = readEvent(this.#memory, session.sessid) } catch { continue }
      if (origin.kind !== "origin" || this.#owners.call(origin.target)) continue
      // A decision's ending is data for whoever asked, never words for the person: the owner that launched it reads it.
      const program = contextDescriptorAt(this.#memory, origin.target)
      if (program !== undefined && programClass(program) === "decision") continue
      const id = session.sessid.toString()
      if (this.#records.at(world.head).has(id)) continue
      const routine = contextDescriptorAt(this.#memory, origin.target)?.name ?? "session"
      const text = returnedText(this.#memory, session.head)
      const argument = this.#argument(origin.argument)
      if (this.#owners.summary(origin.target)) {
        const source = typeof argument["source"] === "string" ? argument["source"] : undefined
        await world.publish(SESSIONS_VIA, head => this.#records.at(head).has(id) ? undefined : {
          // The delivery's own clock: the feed shows when the words came, not when the next admission happened to be.
          value: appendValue(this.#memory, { id, kind: "summary", routine, at: this.#now(), ...(source === undefined ? {} : { source }), ...(text === undefined ? { failed: true } : { text }) }),
        })
        if (text === undefined) this.#logger?.warn("summary.empty", { routine, session: id })
        else this.#logger?.info("summary.delivered", { routine, session: id, characters: text.length })
        continue
      }
      // A task: the conversation that asked hears the result on its own line, when it is not the chat line and still
      // open; the chat line gets the result with a link to the task's line either way, and never a generation. Both
      // hear the same machine value, as data: a value binds the references its words spell, the task's session and the
      // pages it made, so the line that asked can name them; words as text bind nothing (desktop 2026-09-18: a call
      // heard a site's ending as text and could not name the page it named, since the address stood in no edge).
      const requester = this.#requester(origin.parent)
      const heard = requester !== undefined && !requester.equals(chat) && this.#open(world, requester)
      const title = typeof argument["request"] === "string" && argument["request"].trim() !== "" ? argument["request"].trim().slice(0, 80) : routine
      const link = `session:${reference(session.sessid)}`
      const words = text ?? "The task ended without a result."
      const value = appendValue(this.#memory, { id, kind: "task", routine, at: this.#now(), link, title,
        ...(requester === undefined ? {} : { requester: reference(requester) }), ...(text === undefined ? { failed: true } : { text }) })
      // A call hears its words when the floor is free: the floor owner holds them and delivers them at a pause in the
      // people's talk, when it stands; without it the call hears them at once, as any line does.
      const floored = heard && this.#floor !== undefined && isCall(this.#memory, requester!, this.#owners.call)
      const published = await world.publish(SESSIONS_VIA, head => this.#records.at(head).has(id) ? undefined : {
        value,
        ...(heard && !floored ? { effect: { kind: "input" as const, to: requester!, content: [{ kind: "data" as const, address: value, mediaType: "application/json" }],
          options: { source: "machine", origin: { via: SESSIONS_VIA, from: reference(session.sessid) } } } } : {}),
      })
      const held = published !== undefined && floored && this.#floor!.hold({ id, to: requester!, from: session.sessid, value, words, kind: "task" })
      if (published !== undefined && floored && !held) {
        // The floor did not take them: the call hears them now.
        await world.acceptTo(requester!, [{ kind: "data", address: value, mediaType: "application/json" }], { source: "machine", origin: { via: SESSIONS_VIA, from: reference(session.sessid) } })
      }
      this.#logger?.info("task.delivered", { routine, session: id, ...(requester === undefined ? {} : { requester: requester.toString(), heard, ...(held ? { held: true } : {}) }), ...(text === undefined ? { failed: true } : { characters: text.length }) })
    }
  }

  #argument(address: Address): Record<string, unknown> {
    try {
      const value = decodeJson(this.#memory.get(address)!.data())
      return isJsonObject(value) ? value : {}
    } catch { return {} }
  }

  /** The computation that launched a session: the one the parent head belongs to. */
  #requester(parent: Address | undefined): Address | undefined {
    if (parent === undefined) return undefined
    try { return this.#world().identityOf(parent) } catch { return undefined }
  }

  #open(world: SessionsWorld, identity: Address): boolean {
    return world.sessions().some(session => session.sessid.equals(identity) && session.status !== "terminal")
  }
}
