/** Public transport shapes. This file has no imports by law. */

export type WireJson = null | boolean | number | string | readonly WireJson[] | { readonly [key: string]: WireJson }

export type WireLinkPreview = Readonly<{ url: string; title: string; description: string; site: string; image?: string }>

/** A secret as a client may know it, from `GET /secrets`: its name, the places it may be used (an https origin,
 * `mcp:<server>`, `exec`), the last characters of its value as a hint the person recognizes, and when it was set and
 * last used. Never its value: a value crosses this door inward only, in `PUT /secrets/<name>`. */
export type WireSecret = Readonly<{ name: string; uses: readonly string[]; hint: string; updated: string; used?: string }>
/** The machine's secrets and the vendor they rest with ("sealed-file", "hashicorp-vault", "1password-connect"…). */
export type WireSecrets = Readonly<{ vendor: string; secrets: readonly WireSecret[] }>
/** A secret given or changed: a new name needs its value; a standing name without one changes only where it may be used. */
export type WireSecretPut = Readonly<{ value?: string; uses: readonly string[] }>

export type WireTool = Readonly<{
  name: string
  address?: string
  description: string
  parameters: WireJson
}>

export type WirePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; mediaType: string; text?: string; name?: string; path?: string; bytes?: number; screen?: string }>

export type WireInputPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; data: string; mediaType: string; name?: string }>

export type WireMessage = (
  | Readonly<{ role: "user"; content: readonly WirePart[] }>
  | Readonly<{ role: "user"; source: "machine"; content: readonly WirePart[] }>
  | Readonly<{ role: "user"; source: "machine"; call: string; address: string; content: readonly WirePart[] }>
  | Readonly<{
      role: "assistant"
      /** An admitted execution step, not a returned answer. */
      working?: true
      content: readonly WirePart[]
      continuation?: Readonly<{ address: string; mediaType: string }>
      /** `forming` stands on a call a client shows while its generation still writes it: the characters of its
       * argument that have come. The record's calls never carry it. */
      calls?: readonly Readonly<{ id: string; tool: string; args: WireJson; request?: string; argument?: string; target?: string; forming?: number }>[]
    }>
  | Readonly<{ role: "tool"; call: string; address: string; content: readonly WirePart[] }>
) & Readonly<{
  /** The sender's delivery identity, acknowledged by the durable input event. */
  inputId?: string
  /** Observation from which this model generation started; shared with its live draft. */
  at?: string
  address?: string
  origin?: Readonly<{ via: string; from?: string }>
  wake?: false
  session?: WireSession
  /** A recording opened on this line, shown the way a messenger shows a call. */
  recording?: WireRecording
  /** Whose words a recording heard: the owner's voice, another, one not judged, or the sound the computer played. */
  speaker?: "owner" | "other" | "unknown" | "computer"
  /** In a recording's transcript: a span of the capture that could not be carried, with its reason. */
  gap?: Readonly<{ start: number; end: number; reason: string }>
  /** In a recording's transcript: where a line's own sound was kept, the lane and its span in samples on the capture's
   * clock, to be heard again from `GET /recording/sound`. Absent where the recording kept no sound of that lane. */
  sound?: Readonly<{ source: "microphone" | "system"; start: number; end: number }>
  /** Display references from the standing message value, outside model media limits. */
  media?: readonly Extract<WirePart, { kind: "data" }>[]
  /** Observed file versions available to explicit links in this message. */
  files?: readonly Extract<WirePart, { kind: "data" }>[]
}>

/** A returned answer or a live utterance to the person, shared by every projection.
 * Working outputs remain activity even when they contain prose or files. */
export const isReply = (message: WireMessage): boolean => message.role === "assistant"
  && message.working !== true
  && (!message.calls?.length || message.content.some(part => part.kind === "data") || (message.media?.length ?? 0) > 0)

export type WireContext = Readonly<{
  system: string
  systemAddress?: string
  argument?: Readonly<{ address: string; text: string; notice: string }>
  messages: readonly WireMessage[]
  tools: readonly WireTool[]
  addresses: readonly string[]
}>

export type WireBlock = Readonly<{
  address: string
  data: string
  edges: readonly string[]
}>

/** One page of a session's line, the window every long feed reads by: `?limit=N` the newest N messages,
 * `?before=<id>` the N older than a message the reader holds, `?since=<id>` the messages from one on, that one
 * included and read again with the clocks that followed it. A message's `id` is its event on the line, the cursor. */
export type WireConversation = Readonly<{
  head: string
  /** Generation observations whose output, rejection or terminal return is recorded. */
  settled?: readonly string[]
  /** `time` is the wall clock of the admission that carried the message, taken from the record's observations. */
  messages: readonly (WireMessage & Readonly<{ id: string; time?: string }>)[]
  addresses: readonly string[]
  /** The cursor for the page of older messages; absent when the page reaches the line's origin. */
  older?: string
  /** The `since` the reader named is not on this line within reach: this is the newest page instead, and the
   * reader starts over from it. */
  stale?: true
}>

/** A passive recording as the feed shows it: its manifest's state at the head the page was read at. */
export type WireRecording = Readonly<{
  id: string
  /** The session that invoked this capture's routine. */
  caller?: string
  /** The manifest address at that head: the snapshot a reader of the transcript holds. */
  head: string
  status: "open" | "closed"
  /** What opened it: `microphone` for a captured one, the model's own words for its own. */
  source?: string
  count: number
  /** The capture's own clocks: when it began and, once closed by its capture, when it ended. */
  began?: string; ended?: string }>

export type WireSession = Readonly<{ sessid: string; head: string; name: string; status: "terminal" | "waiting" | "ready"; busy: boolean
  /** The session containing the invoking computation, including calls from a frame. */
  caller?: string
  /** What the session is: the conversation itself (listed first, never among the sessions it launched), a voice call
   * (shown the way a messenger shows a call) or a task (Berry's work for the person). */
  kind: "chat" | "voice" | "task"
  /** What the session is about, in the person's own words where the record binds them to its launch, else the
   * request the asking line passed it. */
  title?: string
  /** What an open session is at now: its newest words, or the tools its newest step called (`calling web_search`). */
  doing?: string
  /** How an ended session ended, the one view's fact and exactly one of three: neither flag, it returned.
   * Interrupted, by the person or by a line on their word: it reported no result. */
  cancelled?: true
  /** Closed by the machine on a fault: it reported no result, and its ending on the feed says so in words. */
  failed?: true
  /** The first and last admission clocks the session's own record shows. */
  began?: string; ended?: string }>

export type StatePage = Readonly<{
  mediaRequests?: readonly Readonly<{ sessid: string; kind: "call" | "recording" }>[]
  identity?: string
  generation?: string
  resetting?: boolean
  head: string
  busy: boolean
  status: "terminal" | "waiting" | "ready"
  model: string | null
  models: readonly string[]
  failure?: string
}>

export type WireTraceContentItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; mediaType: string }>

export type WireTraceItem =
  | WireTraceContentItem
  | Readonly<{ kind: "invoke"; tool: string; argument: string }>

export type WireTraceEvent =
  | Readonly<{ kind: "origin"; target: string; argument: string; parent?: string }>
  | Readonly<{ kind: "session"; predecessor: string; head: string }>
  | Readonly<{ kind: "frame"; request: string; slot: number }>
  | Readonly<{ kind: "selection"; predecessor: string; head: string }>
  | Readonly<{ kind: "input"; predecessor: string; content: readonly WireTraceContentItem[]; contentAddress?: string; source?: "machine"; origin?: Readonly<{ via: string; from?: string }>; wake?: false }>
  | Readonly<{ kind: "observation"; predecessor: string; value: string }>
  | Readonly<{ kind: "base"; predecessor: string; value: string }>
  | Readonly<{ kind: "fold"; predecessor: string; by: string; entries: readonly Readonly<{ request: string; slot: number; head: number }>[] }>
  | Readonly<{ kind: "context"; predecessor: string; target: string }>
  | Readonly<{ kind: "control"; predecessor: string; path: readonly string[] | null; at: string; request?: string }>
  | Readonly<{ kind: "rejection"; predecessor: string; reason: string }>
  | Readonly<{ kind: "output"; predecessor: string; items: readonly WireTraceItem[]; contentAddress?: string; continuation?: WireTraceContentItem; source?: "machine"; awaitInput?: true }>
  | Readonly<{ kind: "return"; predecessor: string; value: string; continuation?: WireTraceContentItem; source?: "machine" }>
  | Readonly<{ kind: "result"; predecessor: string; request: string; slot: number; value: string }>

export type TracePage = Readonly<{
  head: string
  base: string
  sessid: string
  frame?: string
  busy: boolean
  status: "terminal" | "waiting" | "ready"
  model: string | null
  models: readonly string[]
  events: readonly Readonly<{ address: string; event: WireTraceEvent }>[]
}>

export type WireGenerating = Readonly<{ kind: "generating"; session: string; at: string; root: boolean; done?: true; thinking?: number
  calls?: readonly Readonly<{ tool: string; chars: number; head: string }>[] }>

export type Notification =
  | Readonly<{ kind: "head"; head: string }>
  | Readonly<{ kind: "activity"; busy: boolean }>
  /** The machine's browsers changed: one opened or closed, a host or driver came or went. A viewer refreshes. */
  | Readonly<{ kind: "browsers" }>
  | Readonly<{ kind: "heartbeat" }>
  /** What a session's generation is making right now: each call the stream has
   * named, by its tool, with the beginning of its argument and its size so far; `done`
   * when the generation ended. `root` says the chat's own line. It carries its news whole: no client refreshes on it. */
  | WireGenerating

/** The Cloud edge's word on a hosted machine's events socket before the machine itself can answer: the machine is
 * starting, it waits for capacity, or its wake was refused with the account's code. A machine never says it. The edge
 * closes that socket with MACHINE_READY_CLOSE once the machine is ready, and the client connects again at once. */
export type WireMachinePhase =
  | Readonly<{ kind: "machine"; phase: "starting" | "queued" }>
  | Readonly<{ kind: "machine"; phase: "refused"; code: string }>
export const MACHINE_READY_CLOSE = 4001

/** A client's word over its events socket: whether the person is looking at it right now. */
export type Attention = Readonly<{ attention: boolean }>

/** A reply the person has not seen, the way a lock screen shows it. Its id is the reply's event address. When the
 * machine decides how loud it is, urgency is a level (0 never as a notice, 3 now) and interrupt the probability that the
 * person should be interrupted; a client under 0.5 shows it silently. Absent, the client shows it as it always did. */
export type WireNotice = Readonly<{ id: string; kind: "reply"; time?: string; title: string; body: string; session?: string; urgency?: number; interrupt?: number }>
/** Replies after the head a client last saw while attentive, oldest first, and whether anyone is looking now. */
export type NoticesPage = Readonly<{ head: string; attended: boolean; notices: readonly WireNotice[] }>

/** What the machine's generations have cost, priced by its catalog from the record's own usage: the budget when
 * one stands, the spend against it, the tokens, and the same by model; `unpriced` counts generations the catalog
 * names no price for. */
export type UsageSpend = Readonly<{ usd: number; tokens: Readonly<{ input: number; output: number; cached: number; reasoning: number }>; generations: number; unpriced?: number }>
export type UsagePage = Readonly<{ budgetUsd?: number; spentUsd: number; tokens: UsageSpend["tokens"]; generations: number; unpriced?: number; models: Readonly<Record<string, UsageSpend>> }>

export type WireFault = Readonly<{ fault: Readonly<{ code: string; hint?: string }> }>

export const HEARTBEAT_MS = 15_000
export const HEARTBEAT_TIMEOUT_MS = HEARTBEAT_MS * 3

/** Screens are application projections of ordinary graph values. */
export type WireScreen = Readonly<{
  address: string
  title: string
}> & (
  | Readonly<{ kind: "app"; url: string }>
  | Readonly<{ kind: "page" | "site" | "text" | "media" | "download"; content: string; mediaType: string }>
)

export const SCREEN_SANDBOX = "allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock"
export const SCREEN_REPORT_BYTES = 16_384

export type WireBrowser = Readonly<{ id: string; title: string; url: string; connected: boolean; driving: boolean; userUntil: number; host: string; view?: string; error?: string }>
