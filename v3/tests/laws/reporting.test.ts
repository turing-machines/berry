import { test } from "node:test"
import assert from "node:assert/strict"
import { makeReporter } from "../../app/src/reporting.ts"
import type { BerryApi } from "../../app/src/api.ts"

/**
 * What this surface tells the author, and when. Two classes off one live
 * tape: a screen-keyed guard ate the second DISTINCT fault of one screen
 * (the author diagnosed from half the evidence), and a bare browser fact
 * taught no mending act (the author collapsed a three-file app into one
 * page while the lawful road was three fences away).
 */
const rig = () => {
  const sent: { block: string; fault: unknown }[] = []
  const api = {
    report: async (_head: string, block: string, fault: unknown) => {
      sent.push({ block, fault })
      return ""
    },
  } as unknown as BerryApi
  return { sent, reporter: makeReporter(api, { draws: [], presses: [], nests: [] }) }
}

const SCREEN = `sha256:${"a".repeat(64)}`

test("identical repeats coalesce; distinct facts about one screen all deliver", () => {
  const { sent, reporter } = rig()
  const css = { code: "page_resource_failed", detail: { url: "http://x/blobs/style.css", element: "link" } }
  const js = { code: "page_resource_failed", detail: { url: "http://x/blobs/game.js", element: "script" } }
  reporter.reportPageFault("main", SCREEN, css)
  reporter.reportPageFault("main", SCREEN, css)
  reporter.reportPageFault("main", SCREEN, js)
  reporter.reportPageFault("main", SCREEN, js)
  assert.equal(sent.length, 2, "two facts, each once — never one, never four")
})

test("a relative miss on a single-file screen teaches the tree road", () => {
  const { sent, reporter } = rig()
  reporter.reportPageFault(
    "main",
    SCREEN,
    { code: "page_resource_failed", detail: { url: "http://x/blobs/style.css", element: "link" } },
  )
  const fault = JSON.stringify(sent[0]!.fault)
  assert.match(fault, /one self-contained file/, "the violated concept is named")
  assert.match(fault, /TREE/, "and the mending act")
  assert.match(fault, /at=<block id>/, "including the road for bytes already imported")
  // The browser's own facts survive the enrichment.
  assert.match(fault, /style\.css/)
})

test("a tree's missing file is told with the tree's own contents and the rebuild fences", () => {
  // THE LIVE TAPE: told only the bare 404, the model invented a
  // marker-file ritual to "rebuild the tree", then rebuilt it one
  // file short. The surface holds the manifest; the fault hands the
  // rebuild pins ready to copy.
  const { sent, reporter } = rig()
  const entry = `sha256:${"e".repeat(64)}`
  const manifest = {
    role: "assistant",
    parts: [{ kind: "json", value: { tree: { "index.html": 0 } } }, { kind: "block", block: entry }],
  }
  reporter.reportPageFault(
    "main",
    SCREEN,
    { code: "page_resource_failed", detail: { url: "http://x/ui/m/game.js", element: "script" } },
    manifest as never,
  )
  const fault = JSON.stringify(sent[0]!.fault)
  assert.ok(!fault.includes("self-contained"), "the road was taken; no single-file lecture")
  assert.match(fault, /the tree holds: index\.html/, "what the tree keeps is named")
  assert.ok(fault.includes(`path=index.html at=${entry}`), "the rebuild fence for a kept file is ready to copy")
  assert.match(fault, /plus the missing file/, "and the mending act names the gap")
  // The browser's own facts survive the enrichment.
  assert.match(fault, /game\.js/)
})

test("faults that are not the known class pass through untouched", () => {
  const { sent, reporter } = rig()
  const error = { code: "page_error", detail: { message: "yaw is not defined", line: 186 } }
  reporter.reportPageFault("main", SCREEN, error)
  assert.deepEqual(sent[0]!.fault, error)
})

test("a fault already standing on the record is never re-reported, by any surface", () => {
  // THE LIVE TAPE: the same page_error landed twice, ~600ms apart — two
  // surfaces (a second tab, a reloaded pane) each observing the same
  // broken page, each with its own session guard. The record is the one
  // memory every surface shares, so the guard reads from it.
  const { sent, reporter } = rig()
  const fault = { code: "page_error", detail: { message: "Uncaught SyntaxError: Unexpected identifier 'animate'", line: 459 } }
  const landed = {
    head: { name: "main", tip: `sha256:${"1".repeat(64)}`, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      {
        id: `sha256:${"1".repeat(64)}`,
        type: "message",
        provenance: { kind: "adapter", data: { adapter: "screen" } },
        payload: { role: "user", parts: [{ kind: "json", value: { screen: { block: SCREEN }, fault } }] },
      },
    ],
    linked: {},
  }
  // The page read is what shares the memory: a fresh reporter — a second
  // tab — learns what the record already holds.
  reporter.reportUndrawn(landed as never)
  reporter.reportPageFault("main", SCREEN, fault)
  assert.equal(sent.length, 0, "zero new information travels zero times")
  // A DIFFERENT fact about the same screen still travels.
  reporter.reportPageFault("main", SCREEN, { code: "page_error", detail: { message: "other", line: 1 } })
  assert.equal(sent.length, 1)
})

test("a browser echo of a settle-time finding is zero information; a new failure still travels", () => {
  // THE LIVE TAPE: the settle-time check reported app.js missing from the
  // tree, the model was already mid-repair — and the browser's 404 about
  // the SAME file landed as a second fault and bought a whole extra
  // repair turn (plus a third orphan file in the workspace). The record
  // told the author already; the echo adds nothing.
  const { sent, reporter } = rig()
  const told = {
    id: `sha256:${"b".repeat(64)}`,
    type: "message",
    provenance: { kind: "machine", data: { actor: "screen" } },
    payload: {
      role: "user",
      parts: [
        {
          kind: "json",
          value: {
            screen: { block: SCREEN },
            fault: {
              code: "tree_incomplete",
              detail: { missing: [{ in: "index.html", references: "app.js" }] },
            },
          },
        },
      ],
    },
  }
  const page = {
    head: { name: "main", tip: told.id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [told],
    linked: {},
  }
  reporter.reportUndrawn(page as never)
  reporter.reportPageFault("main", SCREEN, {
    code: "page_resource_failed",
    detail: { url: "http://x/ui/sha256%3Aabc/app.js", element: "script" },
  })
  assert.equal(sent.length, 0, "the echo of a told gap never travels")
  reporter.reportPageFault("main", SCREEN, {
    code: "page_resource_failed",
    detail: { url: "http://x/ui/sha256%3Aabc/style.css", element: "link" },
  })
  assert.equal(sent.length, 1, "a failure about any OTHER resource travels whole")
})
