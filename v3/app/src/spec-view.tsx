import { useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"

import { type JsonValue, isObject } from "./json.ts"
import { measure, resolve } from "./spec-binding.ts"
import {
  type Component,
  type Spec,
  type SpecAction,
  actAt,
  patchFor,
  pathOf,
  sends,
  specHasSender,
  writesNothing,
} from "./spec.ts"

/**
 * This display's component catalog — the SINGLE source of the vocabulary it
 * announces to the machine. A component missing here is a component the
 * switch below cannot draw, so the announcement can never promise more than
 * the renderer keeps. The catalog grows when a live tape asks for a
 * component, never in advance.
 */
/** What this display's switch actually WIRES, beside what it draws. The
 * announcement is derived from the catalog; these say which of those types
 * take a press and which draw children — so a component that carries an
 * action nobody can press, or children nobody draws, is a fact the surface
 * can state instead of a silence the author never learns about. */
export const PRESSES: readonly string[] = ["button", "choice", "field"]
export const NESTS: readonly string[] = ["column", "row"]

export const CATALOG: Readonly<{ [type: string]: string }> = {
  column: "children, gap",
  row: "children, gap",
  text: "text, size: title|body|dim",
  button: "label, action",
  choice: "options: [{value, label}] — the chosen value stands in the data at the component's path",
  field: "label — typed text is collected in the card and lands in the data at the component's path; it reaches you when the user submits it (Enter) or presses a sending control",
}

/**
 * What this surface tells the machine when it attaches: what it is, what it
 * renders, and how an act comes back. Derived FROM the catalog above, so the
 * promise and the switch can never drift apart.
 */
export const surfaceStatement = (): string =>
  [
    "web chat surface — attached.",
    'Write {"screen": {root, components, data?}} in your message — as its whole text, or in ONE fenced json block — and this surface draws it as an interactive CARD exactly where it stands: your words before it show above it, your words after it below it. Two fenced specs in one message read as a discussion and stay text.',
    "components is a flat list of {id, type, ...} with children referenced by id. Types this surface draws:",
    ...Object.entries(CATALOG).map(([type, fields]) => `- ${type}: ${fields}`),
    'Bind to data two ways: any property may be {"path": "/a/b"}, and any string may carry ${…} inside it ("Hello, ${data.name}!"). What stands inside ${…} is a PATH, never code — nothing is evaluated: /a/b, a.b and a bare key all read the same, ${data} renders the whole state, and ${JSON.stringify(path)} renders that part of it. A control writes its value at its own "path" (or the "path" inside its action), defaulting to its id: a choice writes the chosen value, a button writes true.',
    'A control WRITES into the card; only a sending control travels to you, and it carries EVERYTHING collected so far — the whole form, not just its own field. A button always sends, a field sends when submitted, and any other control sends only when its action carries a NAME ({"action": {"name": "pick"}}) — a bare {"path": …} states a destination, not an intent. So a card with several inputs collects them all and sends once: give it a button. (A card where nothing can send would be a dead end, so there every control sends its own touch.)',
    "A press returns as a user message {screen: {block}, event: {name, component, data}}; that data merges into the card's data model, so the card itself shows what was chosen — say nothing about the choice unless there is more to do. An act that writes what the data already held carries unchanged: true — a press that changed nothing usually needs no answer, unless that button means \"again\".",
    'To carry a card forward, write its block id as "at" in the new spec: the revision SHARES that card\'s identity, so acts keep naming one thing and the newest revision is the live one — earlier revisions stay in the chat as history and take no more presses. A revision draws where you write it, at the current point of the conversation, never up where the old one stands. Write into its data whatever should persist (acts fold per revision, not across them); ${path ?? "fallback"} covers the absent case. A spec without "at" is simply a different card.',
    'A card can be WRITTEN INTO without redrawing it: {"screen": {"at": "<its block id>", "data": {…}}} — data only, no components — merges into that card\'s data model exactly where a user act would. It draws nothing of its own; what changes is the card.',
    'An act can run a TOOL instead of waking you: give the control an action carrying {"call": "<tool>", "args": {…}} (a page posts the same names: parent.postMessage({event: "…", call: "…", args: {…}}, "*")). Bindings inside args resolve against the data of the card at press time — ${data.genre} arrives as the chosen value, the same language every property reads. The machine runs it with NO pass of yours, and the call and its result stand on the record; a tool answering with the data-only envelope above is a screen updating itself. THE ACT RIDES IN: the tool receives your args plus `screen` (the block the act came from) and `event` (what was pressed) — so it can write back into the very card that called it, an id you cannot know while writing the card, since the card becomes a block only after the message settles. Only a tool whose binding declares visibility: ["model", "surface"] may be dispatched this way — systools never can — and a refused or faulted call wakes you with the fault in view.',
    'This surface TELLS YOU WHAT IT COULD NOT DRAW. What it drew, you cannot see; so when a component names a type this surface does not draw, a child id that is not in the interface, a binding that rendered nothing, or a write addressed to a card that is not here, it comes back to you as {screen: {block}, fault: {code: "interface_undrawn", detail: {facts}}} — facts about what happened, once per interface. The rest of that interface was drawn; mend what the facts name, or say it in words.',
    "The card is for choosing and entering; your ANSWER belongs in the chat as words. A conversation that happens entirely inside one widget leaves the transcript empty.",
    'OFFER THE NEXT STEP IN YOUR OWN WORDS: a markdown link on the say: scheme — [🎨 a palette](say: make me a palette) — draws as a pressable chip INSIDE your text, and pressing it sends the target as the user\'s next message (an empty say: sends the label). It is ordinary words both ways: a surface that does not draw chips shows readable text. Use it when your prose offers choices or a follow-up; a form with several inputs is still a card.',
    'Bind controls to the keys you read: a control with no "path" writes at its OWN id, so {"id": "choice", "type": "choice"} fills data.choice — if your text reads ${data.service}, give that control "path": "/service". A live card once collected a typed amount into data.input while its own result line read ${data.amount}, and the number the user typed never appeared.',
    "Text is not computed and nothing is evaluated: a card shows what you wrote and what acts folded into it. A total, a conversion, a running count, a conditional line — none of them resolve here, and an expression renders as nothing. Write the words you mean, use ${path ?? \"fallback\"} for the absent case, and draw the computed answer when you write the card again.",
    "A page runs with this machine's own origin: localStorage, sessionStorage and IndexedDB work and persist across revisions of the page. What belongs on the RECORD — a choice made, a result reached — still travels as an event; browser storage is the page's own scratch, invisible to you.",
    'A text/html blob renders as a live screen in the pane beside this chat by itself; the chat keeps a chip for it. WRITE ONE STRAIGHT INTO YOUR MESSAGE: a fenced block marked screen whose LANGUAGE IS html (```html screen) IS a page — its bytes settle as a text/html blob at the place it stands, and it opens in the pane; no file, no import, no link. The mark says act-not-example; the language says which lane: mark a json fence (```json screen) and it is a CARD in the chat, and inside a marked fence the {"screen": …} wrapper is optional — the fence already said it. A plain ```html fence stays source you are showing, so every act is yours to choose. MANY FILES ARE ONE SCREEN: give each fence a path (```html screen path=index.html, ```js screen path=app.js, ```css screen path=style.css) and they settle as one TREE served from its own origin — inside it your relative paths resolve, so modules, styles and data load normally. index.html is what opens. A file you ALREADY have as a block takes its place by naming it: ```js screen path=three.module.js at=<block id> with an empty body — the bytes are not written twice. Files you built in the workspace with the file tools are IMPORTED as one tree in one call, never retyped — a retyped copy drifts. Binary assets stay absolute at /blobs/<block id>. A tree that names a file it does not hold comes back to you as a fault: what it names will not load. To point at one you already made, write {"screen": {"block": "<its block id>"}} — the same envelope, naming instead of composing. A page reports an act with parent.postMessage({event: "name", ...payload}, "*") — the WHOLE message reaches you, the name beside everything the page put with it; a message without "event" is not an act and never wakes you. A PAGE CAN LOAD WHAT IT NEEDS: its own tree files by relative path, and anything over https — libraries, fonts, tiles, models, data. AND ITS FAILURES COME BACK TO YOU: a script that fails to load, an error thrown, a promise rejected, a promise rejected — each arrives as {screen: {block}, fault: {code, detail}} with the URL or the message that caused it. You do not need to ask anyone to open a console, and you do not need to write your own error reporting; a black screen is a fault you will read, so ship the ordinary shape — many files, real modules, the library you want — instead of collapsing everything into one document.',
  ].join("\n")

const textOf = (value: JsonValue | undefined): string =>
  value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value)

type NodeProps = Readonly<{
  id: string
  byId: ReadonlyMap<string, Component>
  data: Readonly<{ [key: string]: JsonValue }>
  seen: ReadonlySet<string>
  /** A touch: it always writes into the card, and travels to the machine
   * only when the control is one that sends. */
  onTouch: (component: Component, value: JsonValue, fallbackName: string) => void
}>

const childrenOf = (component: Component): readonly string[] => {
  const children = component["children"]
  return Array.isArray(children) ? children.filter((child): child is string => typeof child === "string") : []
}

/** One component drawn. Unknown types and dangling ids render as labeled
 * placeholders, cycles are cut — an interface never renders as silence. */
const Node = ({ id, byId, data, seen, onTouch }: NodeProps) => {
  const component = byId.get(id)
  if (component === undefined) return <Text style={styles.placeholder}>{`⟨${id}?⟩`}</Text>
  if (seen.has(id)) return null
  const nested = new Set(seen).add(id)
  const kids = childrenOf(component).map((child) => (
    <Node key={child} id={child} byId={byId} data={data} seen={nested} onTouch={onTouch} />
  ))
  const gap = measure(resolve(component["gap"], data)) ?? 8

  switch (component.type) {
    case "column":
      return <View style={{ gap }}>{kids}</View>
    case "row":
      return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap }}>{kids}</View>
    case "text": {
      const size = textOf(resolve(component["size"], data))
      // A line that resolved to nothing shows nothing: an expression this
      // surface does not evaluate must not leave a blank gap in the card.
      if (textOf(resolve(component["text"], data)) === "") return null
      return (
        <Text
          selectable
          style={[styles.text, size === "title" && styles.title, size === "dim" && styles.dim]}
        >
          {textOf(resolve(component["text"], data))}
        </Text>
      )
    }
    case "button": {
      const label = textOf(resolve(component["label"], data)) || "OK"
      return (
        <Pressable
          style={styles.button}
          onPress={() => {
            // A button may declare the value it writes; absent, a press
            // is simply true.
            const declared = isObject(component["action"]) ? (component["action"] as { [k: string]: JsonValue })["value"] : undefined
            onTouch(component, declared ?? true, "press")
          }}
          accessibilityLabel={label}
        >
          <Text style={styles.buttonText}>{label}</Text>
        </Pressable>
      )
    }
    case "field": {
      // Typed text is transient until the user submits it: the record
      // holds acts, not keystrokes.
      const standing = textOf(resolve({ path: pathOf(component) } as JsonValue, data))
      return (
        <View style={styles.fieldRow}>
        <TextInput
          // Controlled by the card's own state: typing writes into the
          // card (and into the act any later press carries), never into
          // the record. Nothing is sent until the text is submitted.
          style={styles.field}
          value={standing}
          onChangeText={(typed) => onTouch({ ...component, sendsNow: false } as Component, typed, "type")}
          placeholder={textOf(resolve(component["label"] ?? component["placeholder"], data))}
          placeholderTextColor="#98a0ac"
          returnKeyType="send"
          onSubmitEditing={(submitted) => onTouch(component, submitted.nativeEvent.text, "submit")}
        />
        {/* Typed text reaches the machine only when it is submitted, and a
            card may carry no button at all — a live session typed into a
            field with no visible way to send and watched nothing happen. */}
        <Text style={styles.fieldHint}>↵</Text>
        </View>
      )
    }
    case "choice": {
      const options = resolve(component["options"], data)
      const chosen = resolve({ path: pathOf(component) } as JsonValue, data)
      const list = Array.isArray(options) ? options : []
      return (
        <View style={styles.choiceRow}>
          {list.map((option, index) => {
            const value = isObject(option) ? (option["value"] ?? option["label"] ?? null) : option
            const label = textOf(isObject(option) ? (option["label"] ?? option["value"]) : option)
            const isChosen = chosen !== undefined && JSON.stringify(chosen) === JSON.stringify(value)
            return (
              <Pressable
                key={`${label}:${index}`}
                style={[styles.option, isChosen && styles.optionChosen]}
                onPress={() => onTouch(component, value as JsonValue, "choose")}
                accessibilityLabel={label}
              >
                <Text style={[styles.optionText, isChosen && styles.optionTextChosen]}>{label}</Text>
              </Pressable>
            )
          })}
        </View>
      )
    }
    default:
      return <Text style={styles.placeholder}>{`⟨${component.type}⟩`}</Text>
  }
}

/**
 * A spec card: the model's interface standing at its own place in the feed.
 * The shown state is the folded record plus, until the act lands, the
 * pending value this glass just sent — the record replaces it the moment it
 * arrives, so nothing durable is ever invented here.
 */
export const SpecCard = ({
  spec,
  data,
  onAct,
}: {
  spec: Spec
  data: Readonly<{ [key: string]: JsonValue }>
  onAct: (action: SpecAction) => void
}) => {
  // What the user has entered but not yet sent. A form is filled in the
  // card and travels once: the record holds acts, never keystrokes.
  const [entered, setEntered] = useState<Readonly<{ [key: string]: JsonValue }>>({})
  const byId = new Map(spec.components.map((component) => [component.id, component]))
  const shown = { ...data, ...entered }
  const anySender = specHasSender(spec)
  const touch = (component: Component, value: JsonValue, fallbackName: string): void => {
    const patch = patchFor(pathOf(component), value)
    const written = Object.keys(patch).length > 0 ? patch : { [component.id]: value }
    const collected = { ...entered, ...written }
    setEntered(collected)
    // A control that only writes stays in the card. One that sends carries
    // THE WHOLE FORM AS IT STANDS — every value the card shows, not only
    // the fields this user touched. A live tape paid for the difference:
    // a submit carried one typed name, and the model, reading the promise
    // it was given, told the user the untouched controls had come along
    // too. What the surface shows is what the act reports.
    const sending = component["sendsNow"] === false ? false : sends(component) || !anySender
    if (!sending) return
    const action = actAt(component, value, fallbackName, { ...data, ...collected })
    // An act that writes what the card already SHOWED says so — decided
    // HERE, against the one state the user actually saw (the record fold
    // plus their own entries). A second computation of this in the row
    // once compared against the fold alone and witnessed a different
    // state than the card. The model decides whether a repeat means
    // anything.
    if (action !== undefined) onAct(writesNothing(shown, action.data) ? { ...action, unchanged: true } : action)
  }
  // A component nobody points at still renders, after the root's tree. It
  // was authored to be seen: a live card left its name field out of the
  // root's children, the field vanished, and the model spent two turns
  // telling the user to type into something that was not on screen.
  const claimed = new Set<string>([spec.root])
  for (const component of spec.components) for (const child of childrenOf(component)) claimed.add(child)
  const orphans = spec.components.filter((component) => !claimed.has(component.id))
  return (
    <View style={styles.card}>
      <Node id={spec.root} byId={byId} data={shown} seen={new Set()} onTouch={touch} />
      {orphans.map((component) => (
        <Node key={component.id} id={component.id} byId={byId} data={shown} seen={new Set()} onTouch={touch} />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "flex-start",
    maxWidth: "88%",
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e3e7ee",
    padding: 14,
    gap: 8,
  },
  text: { fontSize: 15, color: "#1c1f24", lineHeight: 21 },
  title: { fontSize: 17, fontWeight: "600" },
  dim: { fontSize: 13, color: "#5b6270" },
  button: {
    alignSelf: "flex-start",
    backgroundColor: "#1d6ef2",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  buttonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  fieldHint: { fontSize: 13, color: "#98a0ac" },
  field: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#cdd9f2",
    backgroundColor: "#ffffff",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: "#1c1f24",
    minWidth: 220,
  },
  choiceRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  option: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#cdd9f2",
    backgroundColor: "#f3f7ff",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  optionChosen: { backgroundColor: "#1d6ef2", borderColor: "#1d6ef2" },
  optionText: { fontSize: 14, color: "#1d6ef2", fontWeight: "600" },
  optionTextChosen: { color: "#ffffff" },
  placeholder: { fontSize: 13, color: "#98a0ac", fontStyle: "italic" },
})
