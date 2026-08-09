/**
 * WHAT THIS SURFACE TELLS THE AUTHOR, exactly once. The model is the only
 * one who can mend an interface and the only one who cannot see it; this
 * module owns the ONE decision of when a report travels: the record
 * remembers what was already said (a reload never repeats it), and the
 * session guards the gap between a send and its landing. It lived inside
 * the page mirror before — a world side-effect in the middle of state
 * application, invisible to review.
 */
import type { BerryApi, HeadPage } from "./api.ts"
import { type JsonValue, isObject } from "./json.ts"
import { type Display, reportedFaultKeys, reportedScreens, undrawnOf } from "./undrawn.ts"

export type Reporter = Readonly<{
  /** Screens whose report already stands on the record, per the last page. */
  said: ReadonlySet<string>
  /** Report every undrawn screen of this page that nobody reported yet. */
  reportUndrawn: (page: HeadPage) => void
  /** Report a fault a live page spoke. Identical repeats coalesce;
   * distinct facts about one screen all deliver. */
  reportPageFault: (head: string, block: string, fault: unknown, isPackage: boolean) => void
}>

export const makeReporter = (api: BerryApi, display: Display): Reporter => {
  /** The send-to-landing guard; the record is the durable memory. */
  const inFlight = new Set<string>()
  let said: ReadonlySet<string> = new Set()
  /** Fault content already landed, refreshed from every page read: the
   * record is the one memory every surface shares. */
  let saidFaults: ReadonlySet<string> = new Set()
  return {
    get said() {
      return said
    },
    reportUndrawn: (page) => {
      said = reportedScreens(page)
      saidFaults = reportedFaultKeys(page)
      for (const undrawn of undrawnOf(page, display)) {
        if (said.has(undrawn.block) || inFlight.has(undrawn.block)) continue
        inFlight.add(undrawn.block)
        void api
          .report(page.head.name, undrawn.block, {
            code: "interface_undrawn",
            detail: {
              facts: undrawn.facts,
              observed: "this surface drew the rest of it",
              mend: "write the interface again with what this surface draws, or say it in words",
            },
          } as never)
          .catch(() => inFlight.delete(undrawn.block))
      }
    },
    reportPageFault: (head, block, fault, isPackage) => {
      // Suppression is by CONTENT, never by screen: a page that refires
      // the SAME error on every re-render costs one delivery, while a
      // second, DIFFERENT fact about the same screen still travels — a
      // live tape lost "game.js failed too" to a screen-keyed guard, and
      // the author diagnosed from half the evidence.
      const enriched = enrichPageFault(fault, isPackage)
      const key = `${block}:${JSON.stringify(enriched)}`
      // The record first, the session second: a fault another surface
      // already landed is zero new information here.
      if (saidFaults.has(key) || inFlight.has(key)) return
      inFlight.add(key)
      void api.report(head, block, enriched as never).catch(() => inFlight.delete(key))
    },
  }
}

/**
 * A KNOWN CLASS gets its mend at the point of failure. A relative sibling
 * on a screen served as ONE file resolves to nothing — the page has no
 * directory around it — and the bare browser fact taught nothing: a live
 * tape watched the model collapse a three-file app into one 17 KB page
 * while the lawful road (a package naming its already-imported blobs) was
 * three fences away. A package's own missing file keeps the bare fact:
 * there the road was taken and the file is genuinely absent.
 */
const enrichPageFault = (fault: unknown, isPackage: boolean): unknown => {
  if (!isObject(fault as JsonValue) || (fault as { code?: string }).code !== "page_resource_failed" || isPackage) {
    return fault
  }
  const detail = (fault as { detail?: JsonValue }).detail
  return {
    ...(fault as object),
    detail: {
      ...(isObject(detail ?? null) ? (detail as object) : {}),
      observed: "this screen is one self-contained file: it has no directory, so a relative path beside it loads nothing",
      mend: "ship the files as one PACKAGE: write each as a marked fence with its path (```js screen path=game.js) — bytes already imported take their place by naming their block (path=<name> at=<block id>) — and index.html is the entry",
    },
  }
}
