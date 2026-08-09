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
import { type Display, reportedOnRecord, undrawnOf } from "./undrawn.ts"
import { readTree } from "../../aci/tree.ts"

export type Reporter = Readonly<{
  /** Report every undrawn screen of this page that nobody reported yet. */
  reportUndrawn: (page: HeadPage) => void
  /** Report a fault a live page spoke. Identical repeats coalesce;
   * distinct facts about one screen all deliver. `manifest` is the
   * faulting screen's own payload when it is a tree — the enrichment
   * below reads it and turns the file pins into the mending act. */
  reportPageFault: (head: string, block: string, fault: unknown, manifest?: JsonValue) => void
}>

export const makeReporter = (api: BerryApi, display: Display): Reporter => {
  /** The send-to-landing guard; the record is the durable memory. */
  const inFlight = new Set<string>()
  let said: ReadonlySet<string> = new Set()
  /** Fault content already landed, refreshed from every page read: the
   * record is the one memory every surface shares. */
  let saidFaults: ReadonlySet<string> = new Set()
  /** References the settle-time checks already reported missing. */
  let missingTold: ReadonlySet<string> = new Set()
  return {
    reportUndrawn: (page) => {
      const reported = reportedOnRecord(page)
      said = reported.screens
      saidFaults = reported.faultKeys
      missingTold = reported.missingRefs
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
    reportPageFault: (head, block, fault, manifest) => {
      // A browser echo of a gap the settle-time check ALREADY reported is
      // zero new information: the record named the reference that loads
      // nothing before any page ran, and a live tape still spent a whole
      // extra repair turn on the echo. A failure about any OTHER resource
      // travels whole.
      const spoken = fault as JsonValue
      if (isObject(spoken) && spoken["code"] === "page_resource_failed") {
        const detail = isObject(spoken["detail"] ?? null) ? (spoken["detail"] as { [k: string]: JsonValue }) : {}
        const url = typeof detail["url"] === "string" ? decodeURIComponent(detail["url"]) : ""
        if ([...missingTold].some((ref) => url.endsWith(`/${ref}`))) return
      }
      // Suppression is by CONTENT, never by screen: a page that refires
      // the SAME error on every re-render costs one delivery, while a
      // second, DIFFERENT fact about the same screen still travels — a
      // live tape lost "game.js failed too" to a screen-keyed guard, and
      // the author diagnosed from half the evidence.
      const held = manifest === undefined ? undefined : readTree(manifest)
      const holds =
        held === undefined ? undefined : [...held.files.entries()].map(([path, target]) => ({ path, block: target }))
      const enriched = enrichPageFault(fault, holds)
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
 * while the lawful road (a tree naming its already-imported blobs) was
 * three fences away. A TREE's missing file once kept the bare fact —
 * and a second tape paid for the silence: told only the 404, the model
 * invented a marker-file ritual to "rebuild the tree", then rebuilt it
 * one file short. The surface HOLDS the manifest, so the fault now names
 * what the tree keeps and hands the rebuild fences ready to copy.
 */
const enrichPageFault = (fault: unknown, holds: readonly Readonly<{ path: string; block: string }>[] | undefined): unknown => {
  if (!isObject(fault as JsonValue) || (fault as { code?: string }).code !== "page_resource_failed") {
    return fault
  }
  const detail = (fault as { detail?: JsonValue }).detail
  const facts = isObject(detail ?? null) ? (detail as object) : {}
  if (holds === undefined) {
    return {
      ...(fault as object),
      detail: {
        ...facts,
        observed: "this screen is one self-contained file: it has no directory, so a relative path beside it loads nothing",
        mend: "ship the files as one TREE: write each as a marked fence with its path (```js screen path=game.js) — bytes already imported take their place by naming their block (path=<name> at=<block id>), files standing in the workspace import as one tree in one call — and index.html is the entry; never retype bytes that exist, a retyped copy drifts",
      },
    }
  }
  const listed = holds.slice(0, 8)
  return {
    ...(fault as object),
    detail: {
      ...facts,
      observed: `the tree holds: ${listed.map((file) => file.path).join(", ")}${holds.length > listed.length ? ", …" : ""} — what its pages reference outside this list loads nothing`,
      mend: `rebuild the tree WHOLE in one message: one marked fence per file it keeps (${listed.map((file) => `path=${file.path} at=${file.block}`).join("; ")}${holds.length > listed.length ? "; …" : ""}) plus the missing file — path=<name> with its bytes in the fence, or at=<block id> if already imported, or import the workspace directory as one tree in one call; a file left out of the fences leaves the tree — and never retype bytes that exist, a retyped copy drifts`,
    },
  }
}
