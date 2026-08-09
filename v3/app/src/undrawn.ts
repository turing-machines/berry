/**
 * WHAT THE SURFACE COULD NOT DRAW, in the author's own terms.
 *
 * The model is the only one who can mend an interface and the only one who
 * cannot see it. The machine already answers the half it can judge — a
 * declared fence whose JSON does not parse. This is the other half, and
 * only the surface knows it: a component of a type this display has never
 * drawn, a child id that points at nothing, a line whose binding resolved
 * to nothing and left a blank where a sentence was meant to stand, a write
 * addressed to a card that is not here.
 *
 * Facts only, in the words of the thing that failed. No advice, no
 * scolding, and nothing about what the model "should" have written: the
 * author reads what happened and decides. Derived FROM the projection
 * (buildFeed), so what this reports and what the user saw can never
 * disagree — and the record remembers what was already said, so a reload
 * never repeats a report.
 */
import { type HeadPage } from "./api.ts"
import { type JsonValue } from "./json.ts"
import { unresolved } from "./spec-binding.ts"
import { heldRecords, spokenJson } from "./page-scan.ts"
import { buildFeed, short, writtenPatchesOf } from "./feed.ts"

export type Undrawn = Readonly<{ block: string; facts: readonly string[] }>

const writtenText = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" && value.includes("${") ? value : undefined

/** Reports ALREADY STANDING on the record, in ONE walk (page-scan.ts): the
 * screens whose author was told (a reload never says it twice), and each
 * fault keyed by its content — the durable memory every surface shares. A
 * session guard lives and dies with one tab: a live tape took the same
 * page_error twice, one delivery per surface showing the page, and the
 * model apologized twice for one missing comma. */
export const reportedOnRecord = (
  page: HeadPage,
): Readonly<{ screens: ReadonlySet<string>; faultKeys: ReadonlySet<string>; missingRefs: ReadonlySet<string> }> => {
  const screens = new Set<string>()
  const faultKeys = new Set<string>()
  const missingRefs = new Set<string>()
  for (const { block } of heldRecords(page)) {
    for (const value of spokenJson(block)) {
      const screen = value["screen"]
      const fault = value["fault"]
      if (fault === undefined || typeof screen !== "object" || screen === null || Array.isArray(screen)) continue
      const named = (screen as { [key: string]: JsonValue })["block"]
      if (typeof named !== "string") continue
      screens.add(named)
      faultKeys.add(`${named}:${JSON.stringify(fault)}`)
      // References the settle-time checks already reported as loading
      // nothing: a browser echo about the same gap is zero information.
      if (typeof fault === "object" && fault !== null && !Array.isArray(fault)) {
        const record = fault as { [key: string]: JsonValue }
        const detail = record["detail"]
        const facts =
          typeof detail === "object" && detail !== null && !Array.isArray(detail)
            ? (detail as { [key: string]: JsonValue })
            : {}
        if (record["code"] === "tree_incomplete" && Array.isArray(facts["missing"])) {
          for (const one of facts["missing"]) {
            if (typeof one === "object" && one !== null && !Array.isArray(one)) {
              const ref = (one as { [key: string]: JsonValue })["references"]
              if (typeof ref === "string") missingRefs.add(ref)
            }
          }
        }
        if (record["code"] === "screen_references_siblings" && Array.isArray(facts["references"])) {
          for (const one of facts["references"]) if (typeof one === "string") missingRefs.add(one)
        }
      }
    }
  }
  return { screens, faultKeys, missingRefs }
}

/** What a display can do, in its own words: the types it draws, the ones
 * it wires a press on, and the ones it draws children for. The display
 * states this beside the catalog it announces, so what it PROMISES and
 * what it reports as undrawn can never disagree. */
export type Display = Readonly<{
  draws: readonly string[]
  presses: readonly string[]
  nests: readonly string[]
}>

export const undrawnOf = (page: HeadPage, display: Display): readonly Undrawn[] => {
  const drawable = new Set(display.draws)
  const presses = new Set(display.presses)
  const nests = new Set(display.nests)
  const found = new Map<string, string[]>()
  const note = (block: string, fact: string): void => {
    const facts = found.get(block) ?? []
    if (!facts.includes(fact)) facts.push(fact)
    found.set(block, facts)
  }
  const cards = new Set<string>()
  const rows = buildFeed(page, "chat")
  for (const row of rows) {
    if (row.kind !== "screen" || row.view.kind !== "spec") continue
    cards.add(row.block)
    if (row.superseded === true) continue
    const { spec, data } = row.view
    const ids = new Set(spec.components.map((component) => component.id))
    for (const component of spec.components) {
      if (!drawable.has(component.type)) {
        // A component that never appeared is ONE fact: what else is
        // strange about it says nothing the author can act on.
        note(row.source, `component "${component.id}" has type "${component.type}", which this surface does not draw`)
        continue
      }
      const children = Array.isArray(component["children"]) ? component["children"] : []
      for (const child of children) {
        if (typeof child === "string" && !ids.has(child)) {
          note(row.source, `component "${component.id}" points at "${child}", which is not in this interface`)
        }
      }
      // DEAD ENDS: lawful, drawn, and not what the author meant. An
      // action on something this surface never makes pressable, children
      // under something that draws none, a choice with nothing to choose.
      if (children.length > 0 && !nests.has(component.type)) {
        note(row.source, `component "${component.id}" of type "${component.type}" carries children, which this surface draws none of`)
      }
      if (component["action"] !== undefined && !presses.has(component.type)) {
        note(
          row.source,
          `component "${component.id}" of type "${component.type}" carries an action, and this surface wires no press on it`,
        )
      }
      if (component.type === "choice" && !(Array.isArray(component["options"]) && component["options"].length > 0)) {
        note(row.source, `component "${component.id}" is a choice with no options, so there is nothing to choose`)
      }
      for (const written of [writtenText(component["text"]), writtenText(component["label"])]) {
        if (written === undefined) continue
        for (const empty of unresolved(written, data)) {
          note(row.source, `in "${component.id}", ${empty.binding} rendered nothing: ${empty.reason}`)
        }
      }
    }
  }
  // A write is answered by the card it names, or by nobody at all. ONE
  // walk (page-scan.ts): a write is found wherever it stands — landed,
  // one wrapper deep, or still queued — the same reach the cards it may
  // name have in the feed.
  for (const { id, block } of heldRecords(page)) {
    for (const patch of writtenPatchesOf(block)) {
      if (!cards.has(patch.at)) {
        note(id, `a write named the card ${short(patch.at)}, which is not in this conversation`)
      }
    }
  }
  return [...found].map(([block, facts]) => ({ block, facts }))
}
