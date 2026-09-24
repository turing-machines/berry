import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { toolLabelAt } from "./context-descriptor.ts"
import { decodeContent, isInvocation, readEvent, requestId, wakesInput, type Event, type EventReader } from "./record.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { parseReference } from "./references.ts"
import { resultText } from "./compile.ts"

/** A view reads the line through the caller's reader when it has one; the record itself otherwise. */
type Read = EventReader | ((address: Address) => Event)

/** How much of a session's request and of its newest words a view carries: enough to tell sessions apart and to
 * say what each is at, never a transcript. */
export const REQUEST_GLIMPSE = 300
export const DOING_GLIMPSE = 160
/** How far back a session's line is read for its newest words: a bound, so a view costs the same at any length. */
const DOING_REACH = 96

const glimpse = (text: string, bound: number): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= bound ? flat : `${flat.slice(0, bound - 1)}…`
}

/** What a session was asked, in the words of its argument: a task's request, a summary's source, or nothing. */
export const sessionRequest = (memory: Pick<Memory, "get">, argument: Address): string | undefined => {
  const value = argumentOf(memory, argument)
  if (!isJsonObject(value)) return undefined
  for (const key of ["request", "source"]) { const held = value[key]; if (typeof held === "string" && held.trim() !== "") return glimpse(held, REQUEST_GLIMPSE) }
  return undefined
}

/** How far back from a launch the asking line is read for the call and the words it answered, how many inputs one
 * asking is joined from, and how far a chain of continuations is followed. */
const ASKED = { reach: 96, inputs: 4, chain: 4 } as const

/** What the person asked, in their own words: the input the launching generation answered, read from the origin's
 * own binding. An origin's `parent` is the asking line's head at the call's admission, where the call still stands
 * pending: the newest output before it that holds this origin's call, its program and its argument with no receipt
 * yet, is the generation that asked, and the waking input before that generation is what it answered, the person's
 * typed message or the words a call heard, a hearing's passages joined to its end. Nothing is bound, and a title and
 * a check keep the argument's `request`, when the machine woke that generation (a timer, a routine, an ending), when
 * the input names a sender (a routed refinement, a page's report, a letter: someone else's words), when the host
 * launched the session and no call stands pending, or when the generation asked for several sessions of the program
 * at once, each then a part of the words that only its own `request` names. A continuation the machine opened keeps
 * what the session it continues was asked. Phone tape 2026-09-20T00:22-00:25Z: the person typed seven words, the chat
 * passed `task` a specification of 1 353 bytes it invented (one self-contained file, sections, texts), and both the
 * chip's title and the completion's `request` read that paraphrase, so `covered` was judged against the model's own
 * invention. */
export const sessionAsked = (memory: Pick<Memory, "get">, sessid: Address, read: Read = address => readEvent(memory, address), bound: number = REQUEST_GLIMPSE, chain: number = ASKED.chain): string | undefined => {
  try {
    const origin = read(sessid)
    if (origin.kind !== "origin" || origin.parent === undefined) return undefined
    const settled = new Set<string>()
    let cursor: Address | undefined = origin.parent, steps = 0, asked: number | undefined
    for (; cursor !== undefined && steps < ASKED.reach; steps++) {
      const event: Event = read(cursor)
      if (event.kind === "origin" || event.kind === "frame") break
      if (event.kind === "result") settled.add(requestId(event.request, event.slot))
      if (event.kind === "output") {
        const at = cursor, calls = event.items.filter(isInvocation), same = calls.filter(call => call.tool.equals(origin.target))
        if (calls.some((call, slot) => call.tool.equals(origin.target) && call.argument.equals(origin.argument) && !settled.has(requestId(at, slot)))) { asked = same.length; cursor = event.predecessor; break }
      }
      cursor = event.predecessor
    }
    if (asked === undefined) {
      // No call stands pending: the host launched it, or the machine opened it to continue a session that ended, with
      // that session's argument and parent, and it keeps what that session was asked.
      const continues = chain > 0 ? argumentOf(memory, origin.argument) : undefined
      return isJsonObject(continues) && typeof continues["continues"] === "string" ? sessionAsked(memory, parseReference(continues["continues"], "continued session"), read, bound, chain - 1) : undefined
    }
    if (asked !== 1) return undefined
    // Newest first: a turn's own steps are walked past to the input that woke it; from there on only more of the
    // person's words, a hearing's passages or a message sent in two, and the machine's silent notes are walked past.
    const said: string[] = []
    let answered = false
    for (; cursor !== undefined && steps < ASKED.reach && said.length < ASKED.inputs; steps++) {
      const event: Event = read(cursor)
      if (event.kind === "origin" || event.kind === "frame") break
      if (event.kind === "input") {
        const theirs = event.source !== "machine" && event.origin?.from === undefined
        if (!theirs && (wakesInput(event) || event.source !== "machine")) break
        if (theirs && (answered || wakesInput(event))) { answered = true; const words = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim(); if (words !== "") said.unshift(words) }
      } else if (answered && (event.kind === "output" || event.kind === "result" || event.kind === "return")) break
      cursor = event.predecessor
    }
    return said.length === 0 ? undefined : glimpse(said.join(" "), bound)
  } catch { return undefined }
}

/** How long a session's title runs. */
export const TITLE_CHARS = 80
/** Presentation comes from the invocation argument, never from neighboring messages. */
export const sessionTitle = (memory: Pick<Memory, "get">, argument: Address): string | undefined => {
  const value = argumentOf(memory, argument)
  return isJsonObject(value) && typeof value["title"] === "string" ? value["title"].trim().slice(0, TITLE_CHARS) || undefined : undefined
}

/** The ending of a session the person, or a line on their word, interrupted: the machine's own value, so every reader
 * of the record tells a cancelled session from one that ended with a result. */
export type Cancellation = Readonly<{ cancelled: true; by: string; reason?: string }>
export const CANCELLED_BY_PERSON = "person"
/** The ending of a session the machine itself closed on a fault, a model that failed, a step limit: its return is
 * the machine's failure value and never a result, and `reason` is the head of that fault. */
export type Failure = Readonly<{ failed: true; reason: string }>
/** How a line ended, exactly one of three and one fact of the record: returned, cancelled or failed. */
export type SessionEnd = Readonly<{ returned: true }> | Cancellation | Failure

/** How a line ended, read from its return in this one place, or nothing while it stands open: the machine's
 * cancellation value, the machine's failure value, or a return of the session's own. Every projection reads this one
 * fact, the view, the wire, the chip, the feed, the notices, the routing and the ending's delivery (phone tape
 * 2026-09-20T00:22-00:25Z: a task's generation failed after 165 s, its return was `{"error":"invalid_model_request"}`,
 * and with no reader of that the chip read "Ended · 2:59" as a success does, the feed and the notices showed nothing
 * and the chat that had promised a result was never woken). */
/** The words a returned value says to the person: its text, or the `text` of a structured result (a summary's). None
 * when it carries no words: a lifecycle return, or a result of fields a model reads. */
export const returnWords = (memory: Pick<Memory, "get">, value: Address): string | undefined => {
  const said = (result: Json): string | undefined => isJsonObject(result) && typeof result["text"] === "string" && result["text"].trim() !== "" ? result["text"].trim() : undefined
  try {
    const parts = decodeContent(memory.get(value)!)
    const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("").trim()
    if (text !== "") {
      // A structured result is written as its JSON text: its words are its `text`, never the JSON itself.
      let result: Json
      try { result = parseJson(text, { repair: false }) as Json } catch { return text }
      return isJsonObject(result) ? said(result) : text
    }
    if (parts.length !== 1 || parts[0]!.kind !== "data" || parts[0]!.mediaType !== "application/json") return undefined
    return said(decodeJson(memory.get(parts[0]!.address)!.data()))
  } catch { return undefined }
}

export const sessionEnd = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address)): SessionEnd | undefined => {
  try {
    let cursor: Address | undefined = head
    for (let steps = 0; cursor !== undefined && steps < 16; steps++) {
      const event: Event = read(cursor)
      if (event.kind === "origin" || event.kind === "frame") return undefined
      if (event.kind !== "return") { cursor = event.predecessor; continue }
      if (event.source !== "machine") return { returned: true }
      try {
        const parts = decodeContent(memory.get(event.value)!)
        const value = parts.length === 1 && parts[0]!.kind === "data" ? decodeJson(memory.get(parts[0]!.address)!.data()) : undefined
        if (isJsonObject(value) && value["cancelled"] === true && typeof value["by"] === "string") return { cancelled: true, by: value["by"], ...(typeof value["reason"] === "string" ? { reason: value["reason"] } : {}) }
        if (isJsonObject(value) && typeof value["error"] === "string") return { failed: true, reason: glimpse(value["error"], DOING_GLIMPSE) }
        // A return that carries nothing, no words and no data, is no result either.
        if (parts.every(part => part.kind === "text" && part.text.trim() === "")) return { failed: true, reason: "no_result" }
      } catch { /* A return that is no content the machine wrote is the session's own. */ }
      return { returned: true }
    }
    return undefined
  } catch { return undefined }
}

/** How much of a predecessor's words a continuation's observation carries: the gist, its line holds the rest. */
const LEFT_GLIMPSE = 600

/** What the session a continuation goes on with left: how it ended, its words and what it made, the facts its successor
 * otherwise read its whole line for (dev 2026-09-20: a continued report task spent four generations, 129 s, on
 * history, recall and a find for its predecessor's files; another loaded an empty return to learn it was empty). */
export const sessionLeft = (memory: Pick<Memory, "get">, sessid: Address, read: Read = address => readEvent(memory, address)): Readonly<{ ended: string; said?: string; made?: readonly string[] }> | undefined => {
  try {
    const origin = read(sessid)
    if (origin.kind !== "origin") return undefined
    const value = argumentOf(memory, origin.argument)
    if (!isJsonObject(value) || typeof value["continues"] !== "string") return undefined
    const head = parseReference(value["continues"], "continued session")
    const end = sessionEnd(memory, head, read)
    let said: string | undefined
    let cursor: Address | undefined = head
    for (let steps = 0; cursor !== undefined && steps < 16; steps++) {
      const event: Event = read(cursor)
      if (event.kind === "origin" || event.kind === "frame") break
      if (event.kind === "return") { said = returnWords(memory, event.value); break }
      cursor = event.predecessor
    }
    const made = sessionMade(memory, head, read)
    return { ended: end === undefined ? "open" : "returned" in end ? "returned" : "cancelled" in end ? "cancelled" : `failed: ${end.reason}`,
      ...(said === undefined ? {} : { said: glimpse(said, LEFT_GLIMPSE) }), ...(made.length === 0 ? {} : { made }) }
  } catch { return undefined }
}

/** How much of what a session holds and heard a view carries: a few things, each a line. */
export const HOLDS_ITEMS = 5
export const HOLDS_GLIMPSE = 110
const HEARD_ITEMS = 3
const HOLDS_REACH = 256
/** The arguments that name outright what a call was about: the search, the page, the file, the command, the ask of a
 * skill. New keys go last, so a call that had a subject keeps it. */
const SUBJECT_KEYS = ["query", "url", "path", "file", "request", "title", "command", "site", "name", "task", "question"] as const
/** What leads a subject composed of a call's own values: its verb and its time. The record keeps an argument's keys
 * sorted, so without them `timer` would read "input ... 09:00 set". */
const LEAD_KEYS = ["op", "action", "kind", "at"] as const
/** A composed subject's bounds: how deep an argument is read, how many of a list, how much text before the view's glimpse. */
const SUBJECT = { depth: 2, items: 4, reach: 2 * HOLDS_GLIMPSE } as const

/** What an argument names outright: the first of the subject keys it holds as words, or nothing. */
const named = (value: Json | undefined): string | undefined => {
  if (isJsonObject(value)) for (const key of SUBJECT_KEYS) { const found = value[key]; if (typeof found === "string" && found.trim() !== "") return found }
  return undefined
}

/** What a call was about, from its own argument: what it names outright, or else its own values, the verb and the
 * time first, the rest as the record keeps them, a value it carries read the same way below it, an address spelled
 * short as a window spells it. Every tool gets a subject this way and no table of tools is kept: `timer` (op, at,
 * action), `send` (to, value), `stop` (process) and the browser's click and type (element, target, text) name none of
 * the subject keys, so their calls reached the completion's facts as a bare tool name, and a routine scheduled as
 * asked was held back as not covered (covered 0.67 over three runs on 2026-09-20; 0.86 with a subject). A call with
 * no argument of its own, a snapshot, a list, is the act its tool names and has none. */
export const callSubject = (value: Json | undefined, depth: number = SUBJECT.depth): string | undefined => {
  const outright = named(value)
  if (outright !== undefined) return outright
  // A subject is words about a call, never a reference: a value that opens with `sha256:` is read by the record as
  // one, so a `load` call's subject, its address cut to twelve characters, made the completion facts unappendable and
  // every task that had loaded a skill was admitted unchecked (eval 2026-09-20: 10 of 18 checks failed silently,
  // "value.calls[0].subject is not a valid sha256: reference"). The scheme is dropped, the characters stay.
  if (typeof value === "string" || typeof value === "number") return String(value).trim().replace(/\b([0-9a-f]{12})[0-9a-f]{52}\b/g, "$1").replaceAll("sha256:", "").slice(0, SUBJECT.reach) || undefined
  if (value === null || typeof value !== "object" || depth < 0) return undefined
  // A verb is a word: `timer`'s action is a value it carries, read in its place after the time.
  const leads = (key: string): boolean => (LEAD_KEYS as readonly string[]).includes(key) && typeof (value as Readonly<Record<string, Json>>)[key] === "string"
  const held: readonly (Json | undefined)[] = Array.isArray(value) ? value.slice(0, SUBJECT.items) : [...LEAD_KEYS.filter(leads), ...Object.keys(value).sort().filter(key => !leads(key))].map(key => (value as Readonly<Record<string, Json>>)[key])
  const parts: string[] = []
  for (const part of held) { const said = parts.join(" ").length >= SUBJECT.reach ? undefined : callSubject(part, depth - 1); if (said !== undefined) parts.push(said) }
  return parts.length === 0 ? undefined : parts.join(" ").slice(0, SUBJECT.reach)
}

const argumentOf = (memory: Pick<Memory, "get">, argument: Address): Json | undefined => {
  try { return decodeJson(memory.get(argument)!.data()) } catch { return undefined /* An argument that is no JSON value names no subject. */ }
}

/** What a session holds, read from its own line newest first: what its calls were about, the searches it ran, the
 * pages it opened, the files it touched, the asks it gave its skills, each as `tool: subject`. A request that goes
 * on with a page or a file is told from one about another by this, never by the session's first words alone. */
export const sessionHolds = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address)): readonly string[] => {
  const held: string[] = []
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < HOLDS_REACH && held.length < HOLDS_ITEMS; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    // The machine's own calls on the line, its checks, are no act of the session: a view of what a task holds or is
    // at names its work (Stan staging trace 2026-09-23: the chat read `doing: "calling completion"` of a task whose
    // page was finished, took the check for a stall and cancelled the work).
    if (event.kind === "output" && event.source !== "machine") {
      for (const item of [...event.items].reverse()) {
        if (!("tool" in item) || held.length >= HOLDS_ITEMS) continue
        // What a session holds is what its calls name outright; a call said by its verb alone tells no request from another.
        const subject = named(argumentOf(memory, item.argument))
        if (subject === undefined) continue
        const line = glimpse(`${toolLabelAt(memory, item.tool)}: ${subject}`, HOLDS_GLIMPSE)
        if (!held.includes(line)) held.push(line)
      }
    }
    cursor = event.predecessor
  }
  return held
}

/** How many of the things a session made a view carries, newest first. */
const MADE_ITEMS = 6
const FILE_WRITERS: readonly string[] = ["write_file", "edit_file"]

/** What a session made, read from its own line newest first: the files its writes put in place, each by its path,
 * and the screens it stored, each as `screen: title`. Read from the receipts, so a write that was refused made
 * nothing, and kept apart from `holds`, which rolls: five newer searches pushed a site's file out of the view, and
 * nothing in it said the file stood (phone call 2026-09-19). */
export const sessionMade = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address), bounds: Readonly<{ items?: number; reach?: number }> = {}): readonly string[] => {
  const made: string[] = []
  const receipts = new Map<string, Address>()
  // A reader that must say how many it left out asks for more than it shows: a view that stops at its bound cannot count.
  const items = bounds.items ?? MADE_ITEMS
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < (bounds.reach ?? HOLDS_REACH) && made.length < items; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "result") receipts.set(requestId(event.request, event.slot), event.value)
    if (event.kind === "output") {
      const calls = event.items.filter(isInvocation)
      for (let slot = calls.length - 1; slot >= 0 && made.length < items; slot--) {
        const receipt = receipts.get(requestId(cursor, slot))
        if (receipt === undefined) continue
        let thing: string | undefined
        try {
          const name = toolLabelAt(memory, calls[slot]!.tool), value = decodeJson(memory.get(receipt)!.data())
          if (!isJsonObject(value)) continue
          if (FILE_WRITERS.includes(name) && typeof value["file"] === "string") { const argument = decodeJson(memory.get(calls[slot]!.argument)!.data()); if (isJsonObject(argument) && typeof argument["path"] === "string") thing = argument["path"] }
          else if (name === "store" && typeof value["title"] === "string" && (typeof value["content"] === "string" || typeof value["url"] === "string")) thing = `screen: ${value["title"]}`
        } catch { /* A receipt or an argument that does not read names nothing made. */ }
        if (thing === undefined) continue
        const line = glimpse(thing, HOLDS_GLIMPSE)
        if (!made.includes(line)) made.push(line)
      }
    }
    cursor = event.predecessor
  }
  return made
}

/** The words a session heard after it was launched, newest first: refinements routed into it, answers to its
 * questions. A task's subject moves with them, so a view that shows only the first request shows a stale one. Its
 * reach is what it reports, never a count of events: the line is read back until it holds its items or reaches the
 * origin (Stan staging trace 2026-09-23: task ce41d1ab's refinements stood more than 256 events back, and its view
 * heard nothing). `since` is the view a reader already holds at an earlier head of the same line: the walk stops
 * there and the earlier words follow, so a line is read once however often it is viewed. */
export const sessionHeard = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address),
  bounds: Readonly<{ items?: number; glimpse?: number; since?: Readonly<{ head: Address; heard: readonly string[] }> }> = {}): readonly string[] => {
  const heard: string[] = []
  const items = bounds.items ?? HEARD_ITEMS
  for (let cursor: Address | undefined = head; cursor !== undefined && heard.length < items;) {
    if (bounds.since !== undefined && cursor.equals(bounds.since.head)) return [...heard, ...bounds.since.heard].slice(0, items)
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "input" && event.source !== "machine") {
      const words = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim()
      if (words !== "") heard.push(glimpse(words, bounds.glimpse ?? DOING_GLIMPSE))
    }
    cursor = event.predecessor
  }
  return heard
}

/** One call of a session's line as its receipt shows it: its identity, `<request>:<slot>`, which a process it started
 * carries too, the tool, what the call was about, and how it came out, `failed` with the head of the fault when the
 * receipt is the machine's failure value or a command's exit other than zero, `pending` while no receipt stands. */
export type SessionCall = Readonly<{ id: string; tool: string; subject?: string; outcome: "returned" | "failed" | "pending"; superseded?: true; error?: string; result?: Readonly<{ address: string; text: string; bytes: number; facts?: Readonly<Record<string, number | boolean | null>> }> }>

/** A session's calls, newest first, each with its outcome read from its receipt: what `holds` says a call was about,
 * this says of how it ended, so a return that speaks of a step can be read against the step (phone 2026-09-19: a
 * task returned that its page was published, and no call of its line had made one). A failure the same tool later
 * returned past is `superseded`: the record keeps it and a check still sees it, marked, after the open failures
 * (Stan staging trace 2026-09-23: an `npm install; find` that exited 1 before three commands that rendered and
 * measured the page held the finished page back as `failed` 0.84). The machine's own calls, its checks, are no act
 * of the session and are not listed. */
export const sessionCalls = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address), bounds: Readonly<{ items?: number; reach?: number }> = {}): readonly SessionCall[] => {
  const calls: SessionCall[] = []
  const receipts = new Map<string, Address>()
  const returned = new Set<string>()
  const items = bounds.items ?? HOLDS_ITEMS, reach = bounds.reach ?? HOLDS_REACH
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < reach && calls.length < items; steps++) {
    const event: Event = read(cursor)
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "result") receipts.set(requestId(event.request, event.slot), event.value)
    if (event.kind === "output" && event.source !== "machine") {
      const invoked = event.items.filter(isInvocation), batch = new Set<string>()
      for (let slot = invoked.length - 1; slot >= 0 && calls.length < items; slot--) {
        const id = requestId(cursor, slot), receipt = receipts.get(id), subject = callSubject(argumentOf(memory, invoked[slot]!.argument))
        let outcome: SessionCall["outcome"] = receipt === undefined ? "pending" : "returned", error: string | undefined
        let facts: Record<string, number | boolean | null> | undefined
        try {
          const value = receipt === undefined ? undefined : decodeJson(memory.get(receipt)!.data())
          if (isJsonObject(value)) facts = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number | boolean | null] => entry[1] === null || typeof entry[1] === "number" || typeof entry[1] === "boolean"))
          if (isJsonObject(value) && typeof value["error"] === "string") { outcome = "failed"; error = glimpse(value["error"], DOING_GLIMPSE) }
          else if (isJsonObject(value) && typeof value["exitCode"] === "number" && value["exitCode"] !== 0) { outcome = "failed"; error = glimpse(`exit ${value["exitCode"]}${typeof value["stderr"] === "string" && value["stderr"].trim() !== "" ? `: ${value["stderr"]}` : ""}`, DOING_GLIMPSE) }
          else if (isJsonObject(value) && (value["ok"] === false || value["isError"] === true)) outcome = "failed"
        } catch { /* A receipt that is no JSON value says nothing of a failure. */ }
        const tool = toolLabelAt(memory, invoked[slot]!.tool)
        // Only a later step goes past a failure: calls of one batch ran side by side.
        const superseded = outcome === "failed" && returned.has(tool)
        if (outcome === "returned") batch.add(tool)
        calls.push({ id, tool, ...(subject === undefined ? {} : { subject: glimpse(subject, HOLDS_GLIMPSE) }), outcome, ...(superseded ? { superseded: true as const } : {}), ...(error === undefined ? {} : { error }),
          ...(receipt === undefined ? {} : { result: { address: `sha256:${receipt}`, ...resultText(memory, receipt, 512), ...(facts === undefined ? {} : { facts }) } }) })
      }
      for (const tool of batch) returned.add(tool)
    }
    cursor = event.predecessor
  }
  return calls
}

/** A link the words of a stop name with an address: `screen:` a page the machine's door published from the workspace
 * as those words were admitted, otherwise a value that stands and opens as the link's attachment. */
const ADDRESSED_LINK = /(?<!!)\[([^\]\n]*)\]\((screen:)?sha256:([0-9a-f]{64})\)/g

/** What the words of a stop deliver by their links, as the machine's own acts beside the session's calls: each page
 * the door published and each value the words attach. Publication is the door's act on a link, never a call on the
 * line, so a check that reads calls alone read "published" as a false claim (Stan staging trace 2026-09-23: a page
 * published and linked was refused with `claimed` 0.89 twelve times and never reached the person). */
export const stopLinks = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address)): readonly Readonly<{ id: string; tool: "publish"; subject: string; outcome: "returned"; made: "page" | "attachment" }>[] => {
  let event: Event
  try { event = read(head) } catch { return [] }
  if (event.kind !== "output" || event.items.some(isInvocation)) return []
  const text = event.items.flatMap(item => item.kind === "text" ? [item.text] : []).join("\n")
  const links = [...text.matchAll(ADDRESSED_LINK)].filter(match => memory.get(parseReference(`sha256:${match[3]!}`, "link")) !== undefined)
  return [...new Map(links.map(match => [match[0], match])).values()].map((match, index) => ({ id: `${head}:link:${index}`, tool: "publish" as const,
    subject: glimpse(match[1]!.trim() || match[3]!.slice(0, 12), HOLDS_GLIMPSE), outcome: "returned" as const, made: match[2] === undefined ? "attachment" as const : "page" as const }))
}

/** Where a web link points, as a source is compared: host without `www.` and path without its trailing slash; the
 * scheme, a query and a fragment say nothing of which page was read. */
const sourceKey = (url: string): string | undefined => {
  let at: URL
  try { at = new URL(url) } catch { return undefined }
  if (at.protocol !== "http:" && at.protocol !== "https:") return undefined
  let path = at.pathname
  try { path = decodeURI(path) } catch { /* a path that does not decode is compared as spelled */ }
  return `${at.hostname.toLowerCase().replace(/^www\./, "")}${path.replace(/\/+$/, "")}`
}

/** The web addresses words name: each Markdown link's destination, balanced parentheses kept, and each bare address,
 * its closing punctuation dropped. */
const MARKDOWN_WEB = /\]\((https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/g
const BARE_WEB = /https?:\/\/[^\s<>()[\]"'`]+/g
const webLinks = (text: string): readonly string[] => {
  const linked = [...text.matchAll(MARKDOWN_WEB)].map(match => match[1]!)
  const bare = [...text.replace(MARKDOWN_WEB, "]()").matchAll(BARE_WEB)].map(match => match[0].replace(/[.,;:!?]+$/, ""))
  return [...linked, ...bare]
}

/** A read that opened a page: a `web_fetch` whose receipt is the page itself or a success status, or a browser step
 * that did not fail, with the addresses it reached (the argument's, a redirect's, the browser's own `Page URL`). A
 * search is no opening: its results are what others said a page holds. */
const opened = (memory: Pick<Memory, "get">, tool: string, argument: Address, receipt: Address): readonly string[] => {
  if (tool !== "web_fetch" && !tool.startsWith("browser")) return []
  const reached: string[] = []
  const argued = argumentOf(memory, argument)
  if (isJsonObject(argued) && typeof argued["url"] === "string") reached.push(argued["url"])
  let value: Json | undefined
  try { value = decodeJson(memory.get(receipt)!.data()) } catch { value = undefined /* a page's text, not a JSON value */ }
  if (isJsonObject(value)) {
    if (typeof value["error"] === "string" || value["isError"] === true || value["ok"] === false) return []
    if (tool === "web_fetch") {
      // The fetch's own receipt shape carries a numeric status; a JSON body it returned whole is the page itself.
      const status = value["status"]
      if ((typeof status === "number" && (status < 200 || status >= 400)) || ["challenged", "timeout", "unreachable"].includes(String(value["outcome"]))) return []
      if (typeof status === "number" && typeof value["url"] === "string") reached.push(value["url"])
    }
  }
  if (tool.startsWith("browser")) for (const match of resultText(memory, receipt, 8192).text.matchAll(/^- Page URL: (\S+)/gm)) reached.push(match[1]!)
  return reached
}

/** How many of a stop's unopened links the check is shown by name; the rest are counted. */
const UNOPENED_ITEMS = 8

/** The web links the words of a stop name that no read of the session opened, as facts beside its calls: a source is
 * grounded by opening it, never by a search result's snippet (Stan staging trace 2026-09-23: a task ran 38 searches
 * and no fetch and cited ratings and pages it had never opened). Whether a link was presented as read is the check's
 * to judge; that it stands unopened is the machine's own fact. */
export const stopSources = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address)): readonly Readonly<{ id: string; tool: "cite"; subject: string; outcome: "unopened" }>[] => {
  let stop: Event
  try { stop = read(head) } catch { return [] }
  if (stop.kind !== "output" || stop.items.some(isInvocation)) return []
  const cited = new Map<string, string>()
  for (const url of webLinks(stop.items.flatMap(item => item.kind === "text" ? [item.text] : []).join("\n"))) {
    const key = sourceKey(url)
    if (key !== undefined && !cited.has(key)) cited.set(key, url)
  }
  if (cited.size === 0) return []
  const reached = new Set<string>(), receipts = new Map<string, Address>()
  for (let cursor: Address | undefined = head; cursor !== undefined;) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "result") receipts.set(requestId(event.request, event.slot), event.value)
    if (event.kind === "output" && event.source !== "machine") {
      event.items.filter(isInvocation).forEach((call, slot) => {
        const receipt = receipts.get(requestId(cursor!, slot))
        if (receipt !== undefined) for (const url of opened(memory, toolLabelAt(memory, call.tool), call.argument, receipt)) { const key = sourceKey(url); if (key !== undefined) reached.add(key) }
      })
    }
    cursor = event.predecessor
  }
  const unopened = [...cited].filter(([key]) => !reached.has(key)).map(([, url]) => url)
  const shown = unopened.slice(0, UNOPENED_ITEMS).map((url, index) => ({ id: `${head}:source:${index}`, tool: "cite" as const, subject: glimpse(url, 2 * HOLDS_GLIMPSE), outcome: "unopened" as const }))
  return unopened.length > UNOPENED_ITEMS ? [...shown, { id: `${head}:source:more`, tool: "cite" as const, subject: `${unopened.length - UNOPENED_ITEMS} more unopened links`, outcome: "unopened" as const }] : shown
}

/** What a session is at now, read from its line newest first: its newest words, or the tools its newest step
 * called, or the newest words it heard; the first of these that stands within reach. */
export const sessionDoing = (memory: Pick<Memory, "get">, head: Address, read: Read = address => readEvent(memory, address)): string | undefined => {
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < DOING_REACH; steps++) {
    let event: Event
    try { event = read(cursor) } catch { return undefined }
    if (event.kind === "origin" || event.kind === "frame") return undefined
    if (event.kind === "output" && event.source !== "machine") {
      const words = event.items.flatMap(item => item.kind === "text" ? [item.text] : []).join(" ").trim()
      if (words !== "") return glimpse(words, DOING_GLIMPSE)
      const calls = event.items.flatMap(item => "tool" in item ? [toolLabelAt(memory, item.tool)] : [])
      if (calls.length > 0) return glimpse(`calling ${[...new Set(calls)].join(", ")}`, DOING_GLIMPSE)
    }
    if (event.kind === "return") {
      try { const words = decodeContent(memory.get(event.value)!).flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim(); if (words !== "") return glimpse(`ended: ${words}`, DOING_GLIMPSE) } catch { /* a return without words says nothing */ }
    }
    if (event.kind === "input" && event.source !== "machine") {
      const words = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim()
      if (words !== "") return glimpse(`heard: ${words}`, DOING_GLIMPSE)
    }
    cursor = event.predecessor
  }
  return undefined
}
