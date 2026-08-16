import { test } from "node:test"
import assert from "node:assert/strict"
import { callProgramOf, GLASS_CALL_PROGRAM_KEY } from "../../clients/glass/src/call-program.ts"
import type { StoreEntryView } from "../../server/wire.ts"

test("docs/LIVE.md the Glass call recipe is ordinary image/Store content, never a compiled prompt", () => {
  const entries: readonly StoreEntryView[] = [
    {
      key: GLASS_CALL_PROGRAM_KEY,
      block: `sha256:${"a".repeat(64)}`,
      value: { value: "line/voice", input: "greet from the image", daemon: true, name: "lines/voice" },
    },
  ]
  assert.deepEqual(callProgramOf(entries), {
    value: "line/voice",
    input: "greet from the image",
    daemon: true,
    name: "lines/voice",
  })
  assert.equal(callProgramOf([]), undefined, "an image without the application binding exposes no dial")
  assert.equal(
    callProgramOf([{ key: GLASS_CALL_PROGRAM_KEY, block: "sha256:bad", value: { value: "line/voice", input: 7 } }]),
    undefined,
    "a malformed recipe never falls back to a hidden compiled default",
  )
})
