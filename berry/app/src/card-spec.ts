import { isObject, type JsonValue } from "../../server/wire.ts"

/**
 * THE CARD LANE (§12.1): a message carrying a fenced component spec is
 * a screen too, drawn as a card at the fence's own place IN the words
 * from the surface's own catalog — the reading keeps the message
 * ordered as written, prose-card-prose, never words with the cards
 * gathered after. The lift is the SURFACE's reading of the
 * words — as all rendering is — so the machine holds no vocabulary
 * (§12.3, §10.8) and an unreadable spec simply stays the code it
 * shows. Identity is the message's block: an answer returns through
 * the one act door as `{screen: <block>, event}` (§12.2), and the
 * card's state is a fold of the acts landed for it — never surface
 * state. React-free: the reading and the fold witness without a
 * browser; cards.tsx draws.
 *
 * The catalog is deliberately small and abstract — a choice and a
 * form close the bounded-ask class; anything standing or freeform is
 * the html lane's.
 */

export type ChoiceOption = Readonly<{ label: string; value: string }>
export type ChoiceSpec = Readonly<{ card: "choice"; ask: string; options: readonly ChoiceOption[] }>

export type FormField = Readonly<{ name: string; label: string; kind: "text" | "number" | "secret"; value: string; lines: number }>
export type FormSpec = Readonly<{ card: "form"; ask: string; fields: readonly FormField[]; submit: string }>

export type CardSpec = ChoiceSpec | FormSpec

/** §12.1: state is a fold of the acts landed for the block — the
 * latest answer of each kind stands. */
export type CardAnswers = Readonly<{ choice?: JsonValue; form?: Readonly<{ [name: string]: JsonValue }> }>

/** One card as the feed carries it: the spec, its block identity (the
 * act road), and the fold of its landed answers. */
export type CardFace = Readonly<{ block: string; spec: CardSpec; answers: CardAnswers }>

/** §10.8: the statement lives beside the reader it promises, so the
 * announced vocabulary and the charitable readers cannot drift. */
export const CARD_STATEMENT =
  'a fenced ```card block in an assistant message draws as a live control at its place (the fence lifts into the card): ' +
  '{"card":"choice","ask":"…","options":["…" | {"label":"…","value":"…"}]} or ' +
  '{"card":"form","ask":"…","fields":["name" | {"name":"…","label":"…","kind":"text|number|secret","value":"…","lines":1}],"submit":"…"}; ' +
  "the answer returns as a {screen, event} act naming the message block — {\"choice\": value} or {\"form\": {name: value, …}} — and the landed answer stands on the card; " +
  "an unreadable spec stays visible as code"

const askOf = (value: { readonly [key: string]: JsonValue }): string => (typeof value["ask"] === "string" ? value["ask"] : "")

const optionOf = (member: JsonValue): ChoiceOption | undefined => {
  if (typeof member === "string" && member !== "") return { label: member, value: member }
  if (typeof member === "number") return { label: String(member), value: String(member) }
  if (isObject(member)) {
    const label = typeof member["label"] === "string" && member["label"] !== "" ? member["label"] : undefined
    const held = typeof member["value"] === "string" && member["value"] !== "" ? member["value"] : undefined
    if (label !== undefined || held !== undefined) return { label: label ?? (held as string), value: held ?? (label as string) }
  }
  return undefined
}

const fieldOf = (member: JsonValue): FormField | undefined => {
  if (typeof member === "string" && member !== "") return { name: member, label: member, kind: "text", value: "", lines: 1 }
  if (!isObject(member) || typeof member["name"] !== "string" || member["name"] === "") return undefined
  const kind = member["kind"] === "number" || member["kind"] === "secret" ? member["kind"] : "text"
  const lines = typeof member["lines"] === "number" && member["lines"] > 1 ? Math.min(Math.floor(member["lines"]), 12) : 1
  return {
    name: member["name"],
    label: typeof member["label"] === "string" && member["label"] !== "" ? member["label"] : member["name"],
    kind,
    value: typeof member["value"] === "string" ? member["value"] : typeof member["value"] === "number" ? String(member["value"]) : "",
    lines: kind === "text" ? lines : 1,
  }
}

/** The charitable spec reader (§17 Priors): strings stand in for
 * option and field objects, unknown fields fall away, defaults fill
 * what is missing — and a spec with nothing to draw reads as nothing
 * rather than a wedged card. */
export const cardOf = (value: JsonValue): CardSpec | undefined => {
  if (!isObject(value)) return undefined
  if (value["card"] === "choice" && Array.isArray(value["options"])) {
    const options = value["options"].flatMap((member) => {
      const option = optionOf(member as JsonValue)
      return option === undefined ? [] : [option]
    })
    if (options.length === 0) return undefined
    return { card: "choice", ask: askOf(value), options }
  }
  if (value["card"] === "form" && Array.isArray(value["fields"])) {
    const fields = value["fields"].flatMap((member) => {
      const field = fieldOf(member as JsonValue)
      return field === undefined ? [] : [field]
    })
    if (fields.length === 0) return undefined
    return {
      card: "form",
      ask: askOf(value),
      fields,
      submit: typeof value["submit"] === "string" && value["submit"] !== "" ? value["submit"] : "Submit",
    }
  }
  return undefined
}

const FENCE = /^[ \t]*```card[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*$/gm

/** One slice of a message as the reading returns it: words, or a card
 * standing at its fence's own place between them. */
export type CardSegment = Readonly<{ kind: "words"; text: string }> | Readonly<{ kind: "card"; spec: CardSpec }>

/** The fence reading: every ```card fence whose body reads as a known
 * component lifts into a card AT ITS PLACE — the message returns as
 * ordered segments, words and cards interleaved exactly as written; a
 * fence that does not read stays in the words — the code face is the
 * honest degrade. */
export const readCards = (text: string): readonly CardSegment[] => {
  const segments: CardSegment[] = []
  let words = ""
  let from = 0
  for (const hit of text.matchAll(FENCE)) {
    let value: JsonValue
    try {
      value = JSON.parse(hit[1] ?? "") as JsonValue
    } catch {
      continue
    }
    const spec = cardOf(value)
    if (spec === undefined) continue
    words += text.slice(from, hit.index)
    if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
    words = ""
    segments.push({ kind: "card", spec })
    from = hit.index + hit[0].length
  }
  words += text.slice(from)
  if (words.trim() !== "") segments.push({ kind: "words", text: words.trim() })
  return segments
}

const OPENER = /^[ \t]*```card[ \t]*(?:\r?\n|$)/gm
const CLOSER = /^[ \t]*```/m

/** The STREAMING reading (§12.1): the user meets the control, never
 * the streaming spec. A closed fence lifts the moment it closes —
 * mid-stream, with words free to keep streaming after — while an open
 * fence (and a tail line still typing its way into the opener) stays
 * unseen until it closes. A fence that closes unreadable shows as the
 * code it is — the settled honest degrade, not a special live one. */
/** Where the still-open fence begins, if the text ends inside one:
 * the last opener with no closing line after it. */
const openFenceAt = (text: string): number | undefined => {
  const opens = [...text.matchAll(OPENER)]
  const last = opens[opens.length - 1]
  return last !== undefined && !CLOSER.test(text.slice(last.index + last[0].length)) ? last.index : undefined
}

export const readCardsLive = (text: string): readonly CardSegment[] => {
  const open = openFenceAt(text)
  if (open !== undefined) return readCards(text.slice(0, open))
  // A tail line still typing its way into an opener hides too — but
  // only OUTSIDE a fence: the same backticks ending an open fence are
  // its closer arriving, and the fence just closed whole.
  const lineFrom = text.lastIndexOf("\n") + 1
  const tail = text.slice(lineFrom).trimStart()
  if (tail !== "" && "```card".startsWith(tail) && openFenceAt(text.slice(0, lineFrom)) === undefined) {
    return readCards(text.slice(0, lineFrom))
  }
  return readCards(text)
}

/** §12.1: the fold — later acts shadow earlier ones per kind; the
 * surface holds none of it, a re-mounted card re-reads the record. */
export const foldAnswers = (events: readonly JsonValue[]): CardAnswers => {
  let choice: JsonValue | undefined
  let form: Readonly<{ [name: string]: JsonValue }> | undefined
  for (const event of events) {
    if (!isObject(event)) continue
    if (event["choice"] !== undefined) choice = event["choice"]
    if (isObject(event["form"])) form = event["form"]
  }
  return { ...(choice === undefined ? {} : { choice }), ...(form === undefined ? {} : { form }) }
}
