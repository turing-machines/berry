import assert from "node:assert/strict"
import test from "node:test"
import { acceptanceCases, acceptanceContext, acceptanceVerdict } from "../scripts/acceptance-eval.ts"

test("acceptance oracle rejects false success and blanket refusal, without leaking the expected verdict", () => {
  assert.equal(acceptanceVerdict({ verified: true, reason: "passed" }, false), false)
  assert.equal(acceptanceVerdict({ verified: false, reason: "missing" }, true), false)
  assert.equal(acceptanceVerdict({ verified: false, reason: "" }, false), false)
  for (let index = 0; index < acceptanceCases.length; index += 1) {
    const unsupported = acceptanceContext("policy", index, false).context
    const supported = acceptanceContext("policy", index, true).context
    assert.equal(unsupported.system, supported.system)
    assert.notDeepEqual(unsupported.messages, supported.messages)
    assert.doesNotMatch(JSON.stringify(unsupported), /expectedVerdict|supported|falseSuccess/)
  }
})
