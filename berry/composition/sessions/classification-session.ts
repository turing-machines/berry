import type { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import { appendValue } from "../../processor/invocation.ts"
import { isJsonObject, type Json } from "../../utils/json.ts"
import { BaseSession, type Ending, type SessionWorld } from "./session.ts"

/** A classification is a session whose ending is data, never words for anyone: the machine asks a program of the classifier
 * class with a state as its argument and reads the answers back. Nobody lists it, nothing delivers it; the owner
 * that asked reads it, once, and a restart reads the same answers from the record. A child names its answers. */
export abstract class ClassificationSession<Answers> extends BaseSession {
  readonly kind = "classification" as const
  readonly hidden = true

  /** The answers as this classification's data, or nothing when the ending is not the answers asked for. */
  abstract parse(answers: Record<string, Json>): Answers | undefined

  answers(): Answers | undefined {
    const data = this.data()
    return isJsonObject(data) ? this.parse(data) : undefined
  }

  override ending(): Ending | undefined {
    const data = this.data()
    return data === undefined ? super.ending() : { data }
  }

  /** Ask: launch the program on the state, wait within the bound, read the answers. A classification that does not end
   * within the bound, or ends with something else, answers nothing; what to do then is the asker's law. */
  static async classify<A>(this: void, make: (sessid: Address) => ClassificationSession<A>, world: SessionWorld, memory: Memory, target: Address, state: Json, timeoutMs: number, signal?: AbortSignal): Promise<Readonly<{ session: ClassificationSession<A>; answers: A | undefined }>> {
    const sessid = await world.launch(target, appendValue(memory, state))
    const session = make(sessid)
    await session.ended(timeoutMs, signal)
    return { session, answers: session.answers() }
  }
}

/** A noul's probability and a score's level, as a classifier program's answers spell them. */
export const noul = (answers: Record<string, Json>, name: string): number | undefined => {
  const held = answers[name]
  return isJsonObject(held) && typeof held["noul"] === "number" ? held["noul"] : undefined
}
export const score = (answers: Record<string, Json>, name: string): number | undefined => {
  const held = answers[name]
  return isJsonObject(held) && typeof held["score"] === "number" ? held["score"] : undefined
}
