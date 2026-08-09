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
  reporter.reportPageFault("main", SCREEN, css, false)
  reporter.reportPageFault("main", SCREEN, css, false)
  reporter.reportPageFault("main", SCREEN, js, false)
  reporter.reportPageFault("main", SCREEN, js, false)
  assert.equal(sent.length, 2, "two facts, each once — never one, never four")
})

test("a relative miss on a single-file screen teaches the package road", () => {
  const { sent, reporter } = rig()
  reporter.reportPageFault(
    "main",
    SCREEN,
    { code: "page_resource_failed", detail: { url: "http://x/blobs/style.css", element: "link" } },
    false,
  )
  const fault = JSON.stringify(sent[0]!.fault)
  assert.match(fault, /one self-contained file/, "the violated concept is named")
  assert.match(fault, /PACKAGE/, "and the mending act")
  assert.match(fault, /at=<block id>/, "including the road for bytes already imported")
  // The browser's own facts survive the enrichment.
  assert.match(fault, /style\.css/)
})

test("inside a package the bare fact stands: the file is genuinely absent", () => {
  const { sent, reporter } = rig()
  reporter.reportPageFault(
    "main",
    SCREEN,
    { code: "page_resource_failed", detail: { url: "http://x/ui/m/missing.js", element: "script" } },
    true,
  )
  assert.ok(!JSON.stringify(sent[0]!.fault).includes("self-contained"), "the road was taken; no lecture")
})

test("faults that are not the known class pass through untouched", () => {
  const { sent, reporter } = rig()
  const error = { code: "page_error", detail: { message: "yaw is not defined", line: 186 } }
  reporter.reportPageFault("main", SCREEN, error, false)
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
  reporter.reportPageFault("main", SCREEN, fault, false)
  assert.equal(sent.length, 0, "zero new information travels zero times")
  // A DIFFERENT fact about the same screen still travels.
  reporter.reportPageFault("main", SCREEN, { code: "page_error", detail: { message: "other", line: 1 } }, false)
  assert.equal(sent.length, 1)
})
