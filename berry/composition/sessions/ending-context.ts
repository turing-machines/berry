import type { Address } from "../../memory/address.ts"
import type { Logger } from "../../utils/log.ts"
import type { InputOptions } from "../../processor/record.ts"
import type { InputContent } from "../../processor/processor.ts"
import type { SpeakingHold } from "../../world/speaking.ts"
import type { SessionEnding } from "../media-sessions.ts"
import type { SessionKind } from "./session.ts"

/** What the completion check said of a task's ending: refused, the ending held back and the task gone on in a
 * continuation that delivers in its place, or delivered, with what stayed unconfirmed, in the seed's words, when the
 * check did not pass and may hold the ending back no more. */
export type Checked = Readonly<{ refused: boolean; unconfirmed?: readonly string[] }>
/** The completion check as a task's ending meets it; the composition owns it. Nothing answered is no check: the
 * ending is delivered as it always was. */
export type CompletionGate = Readonly<{
  /** Whether the check held this session's ending back, in this life or an earlier one: the record's memory. */
  withheld(sessid: Address): boolean
  check(sessid: Address, words: string, at: string): Promise<Checked | undefined>
}>

/** What a session's ending may do, handed to it by the registry: publish on the chat line once, speak to an open
 * line, ask the speaking classifier, launch a summary, and know what the other sessions are. */
export type EndingContext = Readonly<{
  /** The chat's own line, the root. */
  chat: Address
  /** Whether a publication by this id already stands on the chat line: the record's memory, so nothing is delivered twice. */
  published(id: string): boolean
  /** Publish a machine value on the chat line under the sessions' via, with an optional input effect on another line; false when it already stood. */
  publish(id: string, value: Address, effect?: Readonly<{ to: Address; content: InputContent; options: InputOptions }>): Promise<boolean>
  /** Whether a computation stands open now. */
  open(identity: Address): boolean
  /** The kind of the session a computation is, by its program. */
  kindOf(identity: Address): SessionKind | undefined
  /** Launch the summary a kind of ending asks for, when the seed offers it. */
  summarize(kind: "voice" | "recording", ending: SessionEnding): Promise<void>
  /** Whether a summary of this source was launched already. */
  summarized(source: Address): boolean
  speaking: SpeakingHold | undefined
  /** The completion check a task's ending passes before it is delivered, where the machine has one. */
  completion: CompletionGate | undefined
  now(): string
  logger: Logger | undefined
}>
