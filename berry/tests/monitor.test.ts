import assert from "node:assert/strict"
import { test } from "node:test"
import type { Content } from "../memory/block.ts"
import { DeadlineMonitor, StepMonitor } from "../world/monitor.ts"

test("the deadline monitor margin is bounded by a floor, a share, and half the budget", () => {
  assert.equal(DeadlineMonitor.margin(3_600_000), 540_000) // 15% of an hour
  assert.equal(DeadlineMonitor.margin(900_000), 135_000) // 15% of 15 minutes
  assert.equal(DeadlineMonitor.margin(100_000), 50_000) // half-budget cap beats the 60s floor
})

test("the armed deadline monitor speaks the half bearing and the convergence call", async () => {
  const words: Content[] = []
  const monitor = new DeadlineMonitor({ budgetMs: 300, deliver: (content) => words.push(content) })
  monitor.arm()
  await new Promise((resolve) => setTimeout(resolve, 450))
  monitor.disarm()
  assert.equal(words.length, 2)
  for (const word of words) {
    const json = word.find((part) => part.kind === "json")
    assert.ok(json?.kind === "json" && (json.value as { monitor?: string }).monitor === "deadline")
  }
})

test("a disarmed deadline monitor stays silent", async () => {
  const words: Content[] = []
  const monitor = new DeadlineMonitor({ budgetMs: 200, deliver: (content) => words.push(content) })
  monitor.arm()
  monitor.disarm()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(words.length, 0)
})

test("the schedule adds the loop call at two thirds only when it lands before the convergence call", () => {
  const wide = DeadlineMonitor.schedule(900_000)
  assert.deepEqual(wide.map((mark) => mark.call), ["bearing", "loop", "convergence"])
  assert.deepEqual(wide.map((mark) => mark.at), [450_000, 600_000, 765_000])
  const narrow = DeadlineMonitor.schedule(300)
  assert.deepEqual(narrow.map((mark) => mark.call), ["bearing", "convergence"])
})

test("the step budget derives integer phase boundaries without duplicate notices", () => {
  assert.equal(StepMonitor.margin(256), 39)
  assert.deepEqual(StepMonitor.schedule(256), [
    { at: 128, call: "bearing" },
    { at: 171, call: "loop" },
    { at: 217, call: "convergence" },
  ])
  assert.deepEqual(StepMonitor.schedule(4), [{ at: 2, call: "convergence" }])
  assert.deepEqual(StepMonitor.at(256, 127), [])
  const notice = StepMonitor.at(256, 128)[0]
  const json = notice?.find((part) => part.kind === "json")
  assert.deepEqual(json?.kind === "json" ? json.value : undefined, {
    monitor: "steps",
    phase: "bearing",
    spent_steps: 128,
    remaining_steps: 128,
    budget_steps: 256,
  })
})
