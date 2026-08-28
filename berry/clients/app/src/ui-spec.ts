import type { WireContent, WireJson } from "../../../server/wire.ts"
import { recordOf } from "./record.ts"

/**
 * THE UI FENCE (§13): a generated interface is content, not a machine
 * concept — an assistant message carrying a fenced ```ui declaration is
 * showable, drawn at the fence's own place IN the words from the
 * client's own catalog. The lift is the CLIENT's reading of the words,
 * as all rendering is, so the machine holds no vocabulary and an
 * unreadable declaration simply stays the code it shows. Identity is
 * addressed, never positioned: a control is { source output, slot },
 * where the slot counts PHYSICAL ```ui fences (readable or not), so a
 * client upgrade never renumbers the past. State is a fold of the acts
 * landed for the control — never client state. React-free: the reading
 * and the fold witness without a browser; ui-cards.tsx draws.
 *
 * The declaration is a single-key husk, the arrangement pattern the
 * machine already speaks ({tree:[…]}, {sequence:true}): the one key IS
 * the kind. The inline catalog is deliberately small — a choice and a
 * form close the bounded-ask class; anything standing or freeform is
 * the surface/page lane's.
 */

export type ChoiceOption = Readonly<{ label: string; value: string }>
export type ChoiceSpec = Readonly<{ kind: "choice"; ask: string; options: readonly ChoiceOption[] }>

export type FormField = Readonly<{ name: string; label: string; type: "text" | "number" | "secret"; value: string; lines: number }>
export type FormSpec = Readonly<{ kind: "form"; ask: string; fields: readonly FormField[]; submit: string }>

/** A presentation act: the model names a standing face. `from` is the
 * written designation (a visible # spelling) — the feed validates it
 * against the output's own typed parents, the designation law; null
 * takes the face down. */
export type SurfaceSpec = Readonly<{ kind: "surface"; name: string; from: string | null }>

export type UiSpec = ChoiceSpec | FormSpec | SurfaceSpec

/** The control's identity on the act road. */
export type ViewKey = Readonly<{ source: string; slot: number }>

/** State is a fold of the acts landed for the control — the latest
 * answer of each kind stands. */
export type UiAnswers = Readonly<{ choice?: unknown; form?: Readonly<{ [name: string]: unknown }> }>

/** The statement beside the reader it promises (the legacy's law), so
 * the taught vocabulary and the charitable readers cannot drift; the
 * doctrine test binds this line to seed/ui.md. */
export const UI_STATEMENT =
  'a fenced ```ui block in an assistant message is a declaration the eye lifts at its place: ' +
  '{"choice":{"ask":"…","options":["…" | {"label":"…","value":"…"}]}} or ' +
  '{"form":{"ask":"…","fields":["name" | {"name":"…","label":"…","type":"text|number|secret","value":"…","lines":1}],"submit":"…"}} draws a live control; ' +
  '{"surface":{"name":"…","from":"#address"}} presents the named value beside the chat and {"from":null} takes it down; ' +
  "the answer returns as a {view:{source,slot}, event} act — {\"choice\": value} or {\"form\": {name: value, …}} — and the landed answer stands on the control; " +
  "an unreadable declaration stays visible as code"

const askOf = (value: Readonly<{ [key: string]: unknown }>): string => (typeof value["ask"] === "string" ? value["ask"] : "")

const optionOf = (member: unknown): ChoiceOption | undefined => {
  if (typeof member === "string" && member !== "") return { label: member, value: member }
  if (typeof member === "number") return { label: String(member), value: String(member) }
  const held = recordOf(member)
  if (held !== undefined) {
    const label = typeof held["label"] === "string" && held["label"] !== "" ? held["label"] : undefined
    const value = typeof held["value"] === "string" && held["value"] !== "" ? held["value"] : undefined
    if (label !== undefined || value !== undefined) return { label: label ?? (value as string), value: value ?? (label as string) }
  }
  return undefined
}

const fieldOf = (member: unknown): FormField | undefined => {
  if (typeof member === "string" && member !== "") return { name: member, label: member, type: "text", value: "", lines: 1 }
  const held = recordOf(member)
  if (held === undefined || typeof held["name"] !== "string" || held["name"] === "") return undefined
  // `type` is the taught spelling (the HTML input's own word); `kind` is
  // read mercifully — a model raised on the Part vocabulary writes it.
  const written = held["type"] ?? held["kind"]
  const type = written === "number" || written === "secret" ? written : "text"
  const lines = typeof held["lines"] === "number" && held["lines"] > 1 ? Math.min(Math.floor(held["lines"]), 12) : 1
  return {
    name: held["name"],
    label: typeof held["label"] === "string" && held["label"] !== "" ? held["label"] : held["name"],
    type,
    value: typeof held["value"] === "string" ? held["value"] : typeof held["value"] === "number" ? String(held["value"]) : "",
    lines: type === "text" ? lines : 1,
  }
}

/** The charitable declaration reader (the priors' law): strings stand in
 * for option and field objects, unknown fields fall away, defaults fill
 * what is missing — and a declaration with nothing to draw reads as
 * nothing rather than a wedged control. The husk is strict where shape
 * is identity: exactly one key, and that key is the kind. */
export const uiSpecOf = (value: unknown): UiSpec | undefined => {
  const husk = recordOf(value)
  if (husk === undefined) return undefined
  const keys = Object.keys(husk)
  if (keys.length !== 1) return undefined
  const kind = keys[0]
  const body = recordOf(husk[kind as string])
  if (kind === "choice" && body !== undefined && Array.isArray(body["options"])) {
    const options = body["options"].flatMap((member) => {
      const option = optionOf(member)
      return option === undefined ? [] : [option]
    })
    if (options.length === 0) return undefined
    return { kind: "choice", ask: askOf(body), options }
  }
  if (kind === "form" && body !== undefined && Array.isArray(body["fields"])) {
    const fields = body["fields"].flatMap((member) => {
      const field = fieldOf(member)
      return field === undefined ? [] : [field]
    })
    if (fields.length === 0) return undefined
    return {
      kind: "form",
      ask: askOf(body),
      fields,
      submit: typeof body["submit"] === "string" && body["submit"] !== "" ? body["submit"] : "Submit",
    }
  }
  if (kind === "surface" && body !== undefined) {
    const name = body["name"]
    const from = body["from"]
    if (typeof name !== "string" || name === "") return undefined
    if (from !== null && (typeof from !== "string" || from === "")) return undefined
    return { kind: "surface", name, from }
  }
  return undefined
}

const FENCE = /^[ \t]*```ui[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm

/** One slice of a message as the reading returns it: words, or a
 * declaration standing at its fence's own place between them. Every
 * segment born of a fence carries the fence's physical slot. */
export type UiSegment =
  | Readonly<{ kind: "words"; text: string }>
  | Readonly<{ kind: "control"; slot: number; spec: ChoiceSpec | FormSpec }>
  /** `raw` is the fence exactly as written: a declaration whose `from`
   * the record's own edges cannot prove degrades back to this code. */
  | Readonly<{ kind: "surface"; slot: number; spec: SurfaceSpec; raw: string }>

export type UiReading = Readonly<{ segments: readonly UiSegment[]; fences: number }>

/** The fence reading: every ```ui fence whose body reads as a known
 * declaration lifts AT ITS PLACE — the message returns as ordered
 * segments, words and declarations interleaved exactly as written; a
 * fence that does not read stays in the words (the code face is the
 * honest degrade) but still spends its slot. `firstSlot` threads the
 * physical count across a message's several text parts. */
export const readUi = (text: string, firstSlot = 0): UiReading => {
  const segments: UiSegment[] = []
  let words = ""
  let from = 0
  let slot = firstSlot
  for (const hit of text.matchAll(FENCE)) {
    const at = slot
    slot += 1
    let value: unknown
    try {
      value = JSON.parse(hit[1] ?? "")
    } catch {
      continue
    }
    const spec = uiSpecOf(value)
    if (spec === undefined) continue
    words += text.slice(from, hit.index)
    if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
    words = ""
    segments.push(spec.kind === "surface" ? { kind: "surface", slot: at, spec, raw: hit[0].trim() } : { kind: "control", slot: at, spec })
    from = hit.index + hit[0].length
  }
  words += text.slice(from)
  if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
  return { segments, fences: slot - firstSlot }
}

const OPENER = /^[ \t]*```ui[ \t]*(?:\r?\n|$)/gm
const CLOSER = /^[ \t]*```/m

/** Where the still-open fence begins, if the text ends inside one: the
 * last opener with no closing line after it. */
const openFenceAt = (text: string): number | undefined => {
  const opens = [...text.matchAll(OPENER)]
  const last = opens[opens.length - 1]
  return last !== undefined && !CLOSER.test(text.slice(last.index + last[0].length)) ? last.index : undefined
}

/** The STREAMING reading: the user meets the control, never the
 * streaming declaration. A closed fence lifts the moment it closes —
 * mid-stream, with words free to keep streaming after — while an open
 * fence (and a tail line still typing its way into the opener) stays
 * unseen until it closes. A transient control is inert by construction:
 * the message has no block yet, so no act can name it. */
export const readUiLive = (text: string): UiReading => {
  const open = openFenceAt(text)
  if (open !== undefined) return readUi(text.slice(0, open))
  // A tail line still typing its way into an opener hides too — but
  // only OUTSIDE a fence: the same backticks ending an open fence are
  // its closer arriving, and the fence just closed whole.
  const lineFrom = text.lastIndexOf("\n") + 1
  const tail = text.slice(lineFrom).trimStart()
  if (tail !== "" && "```ui".startsWith(tail) && openFenceAt(text.slice(0, lineFrom)) === undefined) {
    return readUi(text.slice(0, lineFrom))
  }
  return readUi(text)
}

/** The fold — later acts shadow earlier ones per kind; the surface holds
 * none of it, a re-mounted control re-reads the record. */
export const foldAnswers = (events: readonly unknown[]): UiAnswers => {
  let choice: unknown
  let form: Readonly<{ [name: string]: unknown }> | undefined
  for (const event of events) {
    const held = recordOf(event)
    if (held === undefined) continue
    if (held["choice"] !== undefined) choice = held["choice"]
    const landed = recordOf(held["form"])
    if (landed !== undefined) form = landed
  }
  return { ...(choice === undefined ? {} : { choice }), ...(form === undefined ? {} : { form }) }
}

/** A landed act as the trace carries it, the door's arrangement:
 * [{kind:"json",value:{view:{slot,event|fault}}},{kind:"block",block:source}].
 * The reader is the compiler's structural twin (processor/compile.ts
 * isViewAct); the doctrine test pins the two against one wire. */
export type ViewActFact = Readonly<{ source: string; slot: number; report: "event" | "fault"; value: WireJson }>

export const viewActOf = (content: WireContent): ViewActFact | undefined => {
  if (content.length !== 2) return undefined
  const [lead, source] = content
  if (lead?.kind !== "json" || source?.kind !== "block") return undefined
  const husk = recordOf(lead.value)
  if (husk === undefined) return undefined
  const keys = Object.keys(husk)
  if (keys.length !== 1 || keys[0] !== "view") return undefined
  const view = recordOf(husk["view"])
  if (view === undefined || !Number.isSafeInteger(view["slot"]) || (view["slot"] as number) < 0) return undefined
  const hasEvent = "event" in view
  if (hasEvent === "fault" in view) return undefined
  return {
    source: source.block,
    slot: view["slot"] as number,
    report: hasEvent ? "event" : "fault",
    value: (hasEvent ? view["event"] : view["fault"]) as WireJson,
  }
}
