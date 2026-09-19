import assert from "node:assert/strict"
import test from "node:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { FIXTURES, checkFixture, classifierPrograms, judge, readFixture } from "../scripts/classifiers-eval.ts"

test("every classifier program of the seed has a fixture of invented examples that fits its parameters and asks only its questions", () => {
  const programs = classifierPrograms()
  assert.deepEqual([...programs.keys()].sort(), ["attention", "compact-fold", "completion", "routing", "speaking"])
  for (const [name, program] of programs) {
    if (name === "compact-fold") { assert.ok(!existsSync(join(FIXTURES, "compact-fold.json")), "compact-fold is proved by the compaction tests and the ladder; its candidates are the record's"); continue }
    const fixture = readFixture(name)
    assert.ok(fixture.cases.length >= 5, `${name} has enough cases`)
    checkFixture(program, fixture)
    for (const held of fixture.cases) assert.doesNotMatch(JSON.stringify(held.state), /[\u0400-\u04FF]/, `${name}: ${held.name}: examples are invented English, never a person's own words`)
  }
  const routing = programs.get("routing")!
  const tasks = [{ slot: "first", status: "working" }]
  assert.throws(() => checkFixture(routing, { program: "routing", cases: [{ name: "x", state: { request: "m", tasks }, expect: { mood: { min: 0.5 } } }] }), /does not ask/)
  assert.throws(() => checkFixture(routing, { program: "routing", cases: [{ name: "x", state: { text: "m" }, expect: { route: { choice: "new" } } }] }))
  assert.throws(() => checkFixture(routing, { program: "routing", cases: [{ name: "x", state: { request: "m", tasks }, expect: { route: { choice: "fifth" } } }] }), /a choice among the options/)
  const attention = programs.get("attention")!
  assert.throws(() => checkFixture(attention, { program: "attention", cases: [{ name: "x", state: readFixture("attention").cases[0]!.state, expect: { interrupt: {} } }] }), /a min or a max/)
})

test("an answer is judged by the bounds the fixture states", () => {
  const answers = { work: { type: "noul" as const, noul: 0.8 }, urgency: { type: "score" as const, score: 2.4, probabilities: { "2": 0.6, "3": 0.4 }, confidence: 0.6 }, team: { type: "choice" as const, choice: "billing", probabilities: { billing: 1 }, confidence: 1 } }
  assert.equal(judge(answers, { work: { min: 0.7 }, urgency: { min: 2, max: 3 }, team: { choice: "billing" } }), undefined)
  assert.match(judge(answers, { work: { min: 0.9 } })!, /below 0.9/)
  assert.match(judge(answers, { urgency: { max: 2 } })!, /above 2/)
  assert.match(judge(answers, { team: { choice: "technical" } })!, /chose billing/)
  assert.match(judge(answers, { mood: { min: 0.5 } })!, /no answer/)
})
