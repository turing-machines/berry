import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { compileSeed } from "../../../composition/seed.ts"
import { readSource } from "../../../composition/source.ts"
import { returned, unbound } from "../program.ts"

test("a return's value is read alone or after the notes that led to it", () => {
  assert.deepEqual(returned('{"action":"done","reply":"","why":"over"}'), { action: "done", reply: "", why: "over" })
  assert.deepEqual(returned('The options are in. {not json} Final:\n{"action":"reply","reply":"Any update?","why":"quiet {so far}"}'), { action: "reply", reply: "Any update?", why: "quiet {so far}" })
  assert.throws(() => returned("I think it went well."), /no JSON value/)
})

test("the judge and the person are generation programs of the bench's own, compiled with no tools and a returns schema", () => {
  const source = readSource(join(import.meta.dirname, "..", "programs"))
  assert.deepEqual([...source.keys()].sort(), ["judge", "person"])
  for (const name of ["judge", "person"]) {
    const descriptor = source.get(name)!
    assert.deepEqual([descriptor.model?.class, descriptor.tools.length, typeof descriptor.returns], ["generation", 0, "object"])
    assert.ok(compileSeed(source, name, new Map()).length > 0)
  }
  // The proposal can never be mistaken for a score of record: the judge's own text says whose the score is.
  assert.match(readFileSync(join(import.meta.dirname, "..", "programs", "judge.md"), "utf8"), /A human sets the real score/)
})

test("a reply's links to the other machine's record are words here, never references that must stand", () => {
  const address = "d72b7ab8647c0feae4ff4995644c52bd79d90343148b027880666ec7564f84df"
  assert.deepEqual(unbound({ transcript: [`assistant: [Dinner near the hotel](session:sha256:${address}) is ready`], facts: { n: 1, none: null, list: [`sha256:${address.slice(0, 12)}`] } }),
    { transcript: ["assistant: [Dinner near the hotel](session:sha256-d72b7ab8647c) is ready"], facts: { n: 1, none: null, list: ["sha256-d72b7ab8647c"] } })
})
