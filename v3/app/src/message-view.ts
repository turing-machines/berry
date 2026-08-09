/**
 * HOW A MESSAGE TEXT READS — the ONE reading both projections use,
 * streaming and settled alike. Two readings once meant two layouts: the
 * transient joined the prose into a single bubble with the card after it
 * while the settled feed split it around the card, and the whole message
 * jumped the moment the block landed.
 *
 * This module owns exactly one decision: the SEGMENTATION of a model's
 * words — where an interface stands in them, what is still being written,
 * and what fence rubble is machinery rather than prose. What a spec IS
 * lives in spec.ts; how its bindings resolve lives in spec-binding.ts. The
 * three change on different tapes, and this one changes on the streaming
 * tapes — the drift-and-jump classes live and die here.
 *
 * An interface stands in the model's own words — the whole message text,
 * ONE fenced json block, or bare on its own line however many lines it
 * spans — because that is the only road it has: a pass folds into text and
 * media parts, and no model can author a JSON part. A PAGE stands the same
 * way, as a fence marked `screen` (aci/written-screen.ts, the machine's own
 * reader): the two lanes must cost a model the same, or the cheap one is
 * the only one it uses.
 */
import { fenceMark, findEchoedProjection, splitWrittenScreens } from "../../aci/written-screen.ts"
import { type JsonValue } from "./json.ts"
import { type ScreenPatch, type Spec, type WrittenScreen, writtenScreenOf } from "./spec.ts"

/** The complete object starting at `start`, however many lines it spans:
 * braces counted, string contents skipped. Absent when it never closes —
 * an interface still being written is not yet an interface. */
const objectAt = (text: string, start: number): string | undefined => {
  if (text[start] !== "{") return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let at = start; at < text.length; at += 1) {
    const character = text[at]!
    if (inString) {
      if (escaped) escaped = false
      else if (character === "\\") escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === "{") depth += 1
    else if (character === "}") {
      depth -= 1
      if (depth === 0) return text.slice(start, at + 1)
    }
  }
  return undefined
}

/**
 * Fence residue around an interface written bare. Providers mangle their
 * own markup — a live tape carried `json` on its own line where the
 * opening fence should have been, and a closing fence after the object —
 * and the wrapper is machinery either way: cutting the interface out must
 * cut the broken fence with it, or the chat shows its rubble.
 */
const RESIDUE_BEFORE = /[ \t]*(?:`{3,}[^\n`]*|json|JSON)[ \t]*\n?$/
const RESIDUE_AFTER = /^[ \t]*\n?[ \t]*`{3,}[a-z]*[ \t]*(?:\n|$)/

/** A fence marker at the very end of the text, with no newline after it.
 * Held back only when it OPENS something: a marker that closes a fence
 * already standing open is complete as written, and hiding it would leave
 * every message that ends in a code block reading as unfinished. */
const TRAILING_FENCE = /(?:^|\n)[ \t]*`{1,3}[^\n`]*$/
const FENCE_LINE = /^[ \t]*`{3}/gm
/** The wrapper around a held-back tail: its marker line is not content. */
const FENCE_OPENING = /^\s*`{3}[^\n]*\n/

const settledText = (text: string): string => {
  let body = text
  // A fence MARKER still being typed: until its line ends, nobody knows
  // whether it opens a page (```html screen) or ordinary code. A marker
  // that CLOSES a fence already open is complete as written — hiding it
  // would leave every message ending in code reading as unfinished.
  const trailing = TRAILING_FENCE.exec(body)
  if (trailing !== null && (body.slice(0, trailing.index).match(FENCE_LINE) ?? []).length % 2 === 0) {
    body = body.slice(0, trailing.index)
  }
  // An OPEN fence that may hold an interface — ```json, or the bare fence
  // providers mangle their own markup into — waits with its marker: it is
  // the wrapper of an envelope still being written, not a line of chat.
  // Every other language streams as the code it plainly is.
  let opened: number | undefined
  let at = 0
  for (const line of body.split("\n")) {
    const marker = /^[ \t]*`{3}(.*)$/.exec(line)
    if (marker !== null) {
      const info = marker[1]!.trim()
      const holds = /^(json)?$/i.test(info) || fenceMark(info) === "interface"
      opened = opened === undefined ? (holds ? at : -1) : undefined
    }
    at += line.length + 1
  }
  if (opened !== undefined && opened >= 0) return body.slice(0, opened)
  // An object begun at a line start and not closed. It waits only inside
  // the interface window, so a long JSON example the model is merely
  // showing keeps streaming as the code it is.
  let begun: number | undefined
  for (const start of body.matchAll(/^[ \t]*\{/gm)) {
    if (start.index === undefined) continue
    const opening = body.indexOf("{", start.index)
    if (objectAt(body, opening) === undefined && body.length - opening <= INTERFACE_WINDOW) begun = opening
  }
  return begun === undefined ? body : body.slice(0, begun)
}

/** An interface being written, recognized before it is finished. The
 * window is bounded so ordinary JSON the model is merely showing keeps
 * streaming as the code it is. */
const INTERFACE_WINDOW = 400
const SPEC_OPENING = /^\s*\{[\s\S]{0,400}?"(?:screen|surface)"\s*:/

/**
 * THE MACHINE'S OWN ANNOUNCEMENT, echoed. A blob part is shown to the
 * model as `[blob block sha256:…: text/html, N bytes — address this block
 * id]`, a tree as its `[screen tree …]` line — and models copy what
 * they see: live sessions ended their answers with those lines verbatim,
 * meaning "here is the screen". A projection of the system's own output is
 * read as the act it plainly is — a pin of the named block. ONE reader
 * (written-screen.ts) serves this transient view and the settlement that
 * makes the record true; only a page (text/html, the type a blob line
 * itself declares) pins here.
 */
const echoedPin = (text: string): Readonly<{ start: number; end: number; block: string }> | undefined => {
  let from = 0
  while (from <= text.length) {
    const found = findEchoedProjection(text.slice(from))
    if (found === undefined) return undefined
    const at = { start: from + found.start, end: from + found.end, block: found.echo.block }
    if (found.echo.kind === "tree" || found.echo.mediaType === "text/html") return at
    from = at.end + 1
  }
  return undefined
}

/**
 * A message reads as an ordered list of SEGMENTS, because that is what the
 * settled record is — text parts and blob parts in the order they were
 * written. The words KEEP THEIR SIDE: a model writes what it is about to
 * show, then shows it, then says what to do with it. Every DECLARED fence
 * is an act at its own place — a message may show several cards. Only the
 * FIRST envelope claims the unmarked look-alikes: after it, a bare object
 * or plain ```json that merely resembles a spec is the model documenting
 * the shape, and stays words. `building` means the tail is unfinished:
 * something has begun and not closed, so there is nothing to draw for it
 * yet and no words follow it.
 */
export type Segment =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "card"; spec: Spec }>
  /** A pin keeps its SOURCE words: a claim naming a block the page does
   * not hold must fall back to the words that made it — a live tape's
   * chat showed "here is the page" and then silently nothing, because
   * the display swallowed a refused claim it could not draw. */
  | Readonly<{ kind: "pin"; block: string; source: string }>
  | Readonly<{ kind: "page"; html: string }>
  /** A write into a card that already stands: it draws no row of its own —
   * what it changes is the card it names. */
  | Readonly<{ kind: "patch"; patch: ScreenPatch }>
  /** A fence that DECLARED an interface and does not hold one. Its source
   * is machinery and must not stand in the chat as words; the author is
   * told by the machine, and the reader is told plainly that something was
   * meant to be here. */
  | Readonly<{ kind: "unreadable" }>

export type MessageView = Readonly<{ segments: readonly Segment[]; building: boolean }>

type Candidate = Readonly<{ start: number; content: number; fenced: boolean; declared?: boolean }>

type RunView = Readonly<{ segments: readonly Segment[]; building: boolean; claimed: boolean }>

const words = (text: string): readonly Segment[] => (text.trim() === "" ? [] : [{ kind: "text", text: text.trim() }])

/**
 * One run of words, read for the interfaces it carries. `claimed` says an
 * interface already stands earlier in this message: what follows UNMARKED
 * is the model documenting the shape, and stays words. A DECLARED fence is
 * an ACT whatever stands before it — the mark is the declaration
 * (written-screen.ts), and a live tape paid for reading it weaker: a
 * message offering a second example card had its first envelope win and
 * the second ```json screen fence printed into the chat as naked JSON.
 * One message may show as many cards as it declares.
 */
const readRun = (text: string, claimed: boolean): RunView => {
  const candidates: Candidate[] = []
  // A fence opening carries whatever its author put there — a language,
  // a title, the machine's own screen mark — and it is ONE fence either way.
  for (const opening of text.matchAll(/```[^\n`]*\n/g)) {
    if (opening.index === undefined) continue
    const from = opening.index + opening[0].length
    const close = text.indexOf("```", from)
    // A fence that DECLARED itself an interface is one whatever its body
    // looks like: the declaration is the type, and demanding the envelope
    // key on top of it is ceremony a model will skip — a live tape marked
    // its fence and wrote the spec's body bare.
    const declared = fenceMark(opening[0].slice(3).trim()) === "interface"
    if (declared || (!claimed && SPEC_OPENING.test(close === -1 ? text.slice(from) : text.slice(from, close)))) {
      candidates.push({ start: opening.index, content: from, fenced: true, declared })
    }
  }
  if (!claimed) {
    for (const start of text.matchAll(/^[ \t]*\{/gm)) {
      if (start.index === undefined) continue
      if (!SPEC_OPENING.test(text.slice(start.index))) continue
      candidates.push({ start: start.index, content: text.indexOf("{", start.index), fenced: false })
    }
  }

  /** What a candidate turns out to be: an interface, ordinary text, or
   * still unfinished (undefined). Closed DECLARED fences never reach this
   * run reader — the one fence walk (splitWrittenScreens) classified them
   * already; here a declared candidate can only be an unfinished tail. */
  const read = (
    candidate: Candidate,
  ): Readonly<{ screen?: WrittenScreen; end: number }> | undefined => {
    const close = candidate.fenced ? text.indexOf("```", candidate.content) : -1
    if (candidate.fenced && close === -1) return undefined
    const source = candidate.fenced ? text.slice(candidate.content, close) : objectAt(text, candidate.content)
    if (source === undefined) return undefined
    const end = candidate.fenced ? close + 3 : candidate.content + source.length
    try {
      const value = JSON.parse(source) as JsonValue
      const screen = writtenScreenOf(value)
      return screen === undefined ? { end } : { screen, end }
    } catch {
      // Broken JSON in an UNMARKED fence is source the model is showing:
      // it stays words. The declared case is judged by the one walk.
      return { end }
    }
  }

  let first: Readonly<{ candidate: Candidate; screen: WrittenScreen; end: number }> | undefined
  let consumed = 0
  for (const candidate of [...candidates].sort((a, b) => a.start - b.start)) {
    // A fenced interface and the bare object inside it are ONE candidate:
    // reading both read a single card twice.
    if (candidate.start < consumed) continue
    const outcome = read(candidate)
    // Still being written, and nothing has been read yet: there is nothing
    // to draw, and the words after it are not written.
    if (outcome === undefined) {
      return { segments: words(text.slice(0, candidate.start)), building: true, claimed }
    }
    consumed = outcome.end
    if (outcome.screen === undefined) continue
    first = { candidate, screen: outcome.screen, end: outcome.end }
    break
  }
  if (first === undefined) {
    // An echoed machine line after a claimed interface is documentation,
    // like every unmarked look-alike; a DECLARED fence alone outranks the
    // claim, because its mark is a declaration and an echo carries none.
    const echoed = claimed ? undefined : echoedPin(text)
    if (echoed !== undefined) {
      const before = text.slice(0, echoed.start)
      const rest = readRun(text.slice(echoed.end), true)
      return {
        segments: [
          ...words(before),
          { kind: "pin", block: echoed.block, source: text.slice(echoed.start, echoed.end) },
          ...rest.segments,
        ],
        building: rest.building,
        claimed: true,
      }
    }
    return { segments: words(text), building: false, claimed }
  }

  const before = text.slice(0, first.candidate.start).replace(RESIDUE_BEFORE, "")
  const interface_: Segment =
    first.screen.kind === "spec"
      ? { kind: "card", spec: first.screen.spec }
      : first.screen.kind === "patch"
        ? { kind: "patch", patch: first.screen.patch }
        : { kind: "pin", block: first.screen.block, source: text.slice(first.candidate.start, first.end).trim() }
  // The rest of the run reads on, claimed: a later DECLARED fence is the
  // next act at its own place; an unmarked look-alike stays words.
  const rest = readRun(text.slice(first.end).replace(RESIDUE_AFTER, ""), true)
  return { segments: [...words(before), interface_, ...rest.segments], building: rest.building, claimed: true }
}

/**
 * The whole message: pages leave the words where they were written, and
 * each remaining run is read for the one interface it may carry.
 */
export const readMessage = (text: string): MessageView => {
  const body = settledText(text)
  const segments: Segment[] = []
  let claimed = false
  for (const run of splitWrittenScreens(body)) {
    if (run.kind === "screen") {
      segments.push({ kind: "page", html: run.html })
      continue
    }
    // A page still being written: the document must not stream into the
    // chat as prose, and nothing stands after an unfinished tail.
    if (run.kind === "opening") return { segments, building: true }
    // A DECLARED interface, found by the one fence walk both sides read:
    // here it takes its face. A broken body is a plain gap (the machine
    // told its author); valid JSON that is no interface stays the words
    // it plainly is. The fence already said "screen", so the envelope key
    // inside it is optional.
    if (run.kind === "interface") {
      let value: JsonValue | undefined
      try {
        value = JSON.parse(run.body) as JsonValue
      } catch {
        value = undefined
      }
      if (value === undefined) {
        segments.push({ kind: "unreadable" })
        continue
      }
      const screen = writtenScreenOf(value) ?? writtenScreenOf({ screen: value })
      if (screen === undefined) {
        segments.push(...words(run.source))
        continue
      }
      segments.push(
        screen.kind === "spec"
          ? { kind: "card", spec: screen.spec }
          : screen.kind === "patch"
            ? { kind: "patch", patch: screen.patch }
            : { kind: "pin", block: screen.block, source: run.source },
      )
      claimed = true
      continue
    }
    const view = readRun(run.text, claimed)
    segments.push(...view.segments)
    claimed = view.claimed
    if (view.building) return { segments, building: true }
  }
  // The tail that has not settled yet: an interface may be opening there,
  // and the surface says so instead of drawing half an envelope.
  // An interface already standing is not un-done by a later LOOK-ALIKE
  // (the model documenting the shape it just used) — but a later DECLARED
  // fence is the next act, and its opening reports building like any.
  const tail = text.slice(body.length)
  const opening = /^\s*`{3}([^\n]*)(?:\n|$)/.exec(tail)
  const declaredTail = opening !== null && fenceMark(opening[1]!.trim()) === "interface"
  return { segments, building: declaredTail || (!claimed && SPEC_OPENING.test(tail.replace(FENCE_OPENING, ""))) }
}
