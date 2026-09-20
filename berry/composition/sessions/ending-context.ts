import type { Address } from "../../memory/address.ts"
import type { Logger } from "../../utils/log.ts"
import type { InputOptions } from "../../processor/record.ts"
import type { InputContent } from "../../processor/processor.ts"
import type { SpeakingHold } from "../../world/speaking.ts"
import type { SessionEnding } from "../media-sessions.ts"
import type { SessionKind } from "./session.ts"

/** What a session's ending may do, handed to it by the registry: publish on the chat line once, speak to an open
 * line, ask the speaking classifier, launch a summary, and know what the other sessions are. */
export type EndingContext = Readonly<{
  /** The chat's own line, the root. */
  chat: Address
  /** Whether a publication by this id already stands on the chat line: the record's memory, so nothing is delivered twice. */
  published(id: string): boolean
  /** Publish a machine value on the chat line under the sessions' via, with an optional input effect on another line; false when it already stood.
   * `wake` makes the publication itself wake the chat: an ending the chat must tell the person of, where every other is evidence that wakes nothing. */
  publish(id: string, value: Address, effect?: Readonly<{ to: Address; content: InputContent; options: InputOptions }>, wake?: true): Promise<boolean>
  /** Whether a computation stands open now. */
  open(identity: Address): boolean
  /** The kind of the session a computation is, by its program. */
  kindOf(identity: Address): SessionKind | undefined
  /** Launch the summary a kind of ending asks for, when the seed offers it. */
  summarize(kind: "voice" | "recording", ending: SessionEnding): Promise<void>
  /** Whether a summary of this source was launched already. */
  summarized(source: Address): boolean
  speaking: SpeakingHold | undefined
  now(): string
  logger: Logger | undefined
}>
