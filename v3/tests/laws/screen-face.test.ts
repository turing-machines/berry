import { test } from "node:test"
import assert from "node:assert/strict"
import { newestScreenOf } from "../../app/src/feed.ts"

/**
 * TRANSPORT IS NOT DELIVERY. A live tape: the model imported its entry
 * html (a tool result carrying the blob), and the pane stood the blob up
 * as the newest screen BEFORE the tree settled — rendered it naked,
 * with no directory, and fired a false "self-contained file" fault at an
 * author who was mid-delivery. The stale fault then talked the author
 * into replacing the correct two-file tree it had already shipped
 * with a one-file one, and the author went on to invent a marker-file
 * ritual to escape. A screen is what the author DELIVERED: a blob wears
 * the face only when the author's own words carry it — a user
 * attachment, an assistant pin, a settled manifest — never a tool
 * result's cargo.
 */

const BLOB = `sha256:${"a".repeat(64)}`
const CARRIER = `sha256:${"b".repeat(64)}`
const MANIFEST = `sha256:${"c".repeat(64)}`

const blobView = { id: BLOB, type: "blob", provenance: { kind: "machine" }, payload: { blob: "sha256:" + "f".repeat(64), mediaType: "text/html", size: 5302 } }

const pageWith = (carrierRole: string, extra: { [k: string]: unknown } = {}): unknown => ({
  head: { name: "main", tip: CARRIER, epoch: 0, status: "open", inputQueue: [] },
  activity: { busy: false },
  trajectory: [
    {
      id: CARRIER,
      type: "message",
      provenance: { kind: "machine" },
      payload: { role: carrierRole, parts: [{ kind: "block", block: BLOB }], ...(carrierRole === "tool_result" ? { call: "sha256:" + "d".repeat(64), status: "ok" } : {}) },
    },
  ],
  linked: { [BLOB]: blobView },
  ...extra,
})

test("a blob carried only by a tool result never wears the face", () => {
  assert.equal(newestScreenOf(pageWith("tool_result") as never), undefined)
})

test("the author's own words give a blob the face: an assistant pin or a user attachment", () => {
  assert.equal(newestScreenOf(pageWith("assistant") as never)?.block, BLOB)
  assert.equal(newestScreenOf(pageWith("user") as never)?.block, BLOB)
})

test("a settled manifest is the face, and its entry blob never stands alone", () => {
  const page = {
    head: { name: "main", tip: MANIFEST, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [
      // The import's transport, first on the tape — exactly the moment
      // the live pane jumped the gun.
      {
        id: CARRIER,
        type: "message",
        provenance: { kind: "machine" },
        payload: { role: "tool_result", call: "sha256:" + "d".repeat(64), status: "ok", parts: [{ kind: "block", block: BLOB }] },
      },
      {
        id: MANIFEST,
        type: "message",
        provenance: { kind: "machine" },
        payload: { role: "assistant", parts: [{ kind: "json", value: { tree: { "index.html": 0 } } }, { kind: "block", block: BLOB }] },
      },
    ],
    linked: { [BLOB]: blobView },
  }
  const face = newestScreenOf(page as never)
  assert.equal(face?.block, MANIFEST)
  assert.equal(face?.tree, true)
})
