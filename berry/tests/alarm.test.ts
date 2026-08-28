import assert from "node:assert/strict"
import { test } from "node:test"
import type { Content } from "../memory/block.ts"
import { Alarm } from "../world/alarm.ts"

test("the alarm margin is bounded by a floor, a share, and half the budget", () => {
  assert.equal(Alarm.margin(3_600_000), 540_000) // 15% of an hour
  assert.equal(Alarm.margin(900_000), 135_000) // 15% of 15 minutes
  assert.equal(Alarm.margin(100_000), 50_000) // half-budget cap beats the 60s floor
})

test("the armed alarm speaks the half bearing and the convergence call", async () => {
  const words: Content[] = []
  const alarm = new Alarm({ budgetMs: 300, deliver: (content) => words.push(content) })
  alarm.arm()
  await new Promise((resolve) => setTimeout(resolve, 450))
  alarm.disarm()
  assert.equal(words.length, 2)
  for (const word of words) {
    const json = word.find((part) => part.kind === "json")
    assert.ok(json?.kind === "json" && (json.value as { alarm?: string }).alarm === "deadline")
  }
})

test("a disarmed alarm stays silent", async () => {
  const words: Content[] = []
  const alarm = new Alarm({ budgetMs: 200, deliver: (content) => words.push(content) })
  alarm.arm()
  alarm.disarm()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(words.length, 0)
})

test("the schedule adds the loop call at two thirds only when it lands before the convergence call", () => {
  const wide = Alarm.schedule(900_000)
  assert.deepEqual(wide.map((mark) => mark.call), ["bearing", "loop", "convergence"])
  assert.deepEqual(wide.map((mark) => mark.at), [450_000, 600_000, 765_000])
  const narrow = Alarm.schedule(300)
  assert.deepEqual(narrow.map((mark) => mark.call), ["bearing", "convergence"])
})
