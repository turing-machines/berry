import type { LiveSpeaker } from "../model.ts"

/** The names the machine answers to when someone in the room says them, in the scripts the person may use. */
export const MACHINE_NAMES: readonly string[] = ["berry", "бэрри", "берри", "бери"]
export type Floor = "turn" | "context"

const NAMED = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${MACHINE_NAMES.join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu")

/** Whether words say the machine's name: an address to it, whoever speaks. */
export const addressed = (text: string): boolean => NAMED.test(text)

/** Whether words heard in a room are the machine's to answer, one law for every room it takes part in. The person
 * the machine belongs to is always speaking to it in a call of their own, and so are words no one attributed; anyone
 * else is when they address it by name; a voice the room could not place is the room's unless it addresses it, since
 * a fragment identification could not place is far more often the television than the person (desktop 2026-09-17:
 * "And" from a video answered). Everything else stands on the line as context the machine has heard. */
export const floor = (speaker: LiveSpeaker | undefined, text: string): Floor =>
  speaker === "owner" || speaker === undefined ? "turn" : addressed(text) ? "turn" : "context"
