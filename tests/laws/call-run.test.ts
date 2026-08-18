import { test } from "node:test"
import assert from "node:assert/strict"
import { callRunOf, CALL_RUN_KEY } from "../../clients/glass/src/call-run.ts"
import type { MapEntryView } from "../../server/wire.ts"

test("docs/LIVE.md the Glass call recipe is ordinary image/Store content, never a compiled prompt", () => {
  const entries: readonly MapEntryView[] = [
    {
      key: CALL_RUN_KEY,
      block: `sha256:${"a".repeat(64)}`,
      value: { map: [{ key: "system", value: ["run/call/prompt"] }], input: "greet from the image", wait: true, name: "lines/voice" },
    },
  ]
  assert.deepEqual(callRunOf(entries), {
    input: "greet from the image",
    wait: true,
    name: "lines/voice",
    map: [{ key: "system", value: ["run/call/prompt"] }],
  })
  assert.equal(callRunOf([]), undefined, "an image without the application binding exposes no dial")
  assert.equal(
    callRunOf([{ key: CALL_RUN_KEY, block: "sha256:bad", value: { map: [{ key: "system", value: ["run/call/prompt"] }], input: 7 } }]),
    undefined,
    "a malformed recipe never falls back to a hidden compiled default",
  )
})
