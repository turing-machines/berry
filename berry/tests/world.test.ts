import assert from "node:assert/strict"
import { test } from "node:test"
import { Clock } from "../world/clock.ts"

test("Clock records only the explicitly supplied source", async () => {
  const content = await new Clock({ now: () => new Date("2026-08-24T12:00:00.000Z") }).invoke({})
  assert.deepEqual(content, [{ kind: "json", value: { ok: true, time: "2026-08-24T12:00:00.000Z" } }])
})
