import { test } from "node:test"
import assert from "node:assert/strict"
import { buildRedactor } from "../../composition/redaction.ts"

test("the redactor scrubs by name convention, marks with name and length, and skips short generic values", () => {
  const redact = buildRedactor({
    SERPER_API_KEY: "sk-serper-0123456789",
    TG_BOT_TOKEN: "123456:AA-telegram-token",
    SOME_SECRET: "hunter2-long-enough",
    PORT: "4626",
    SHORT_KEY: "tiny",
    PLAIN_NAME: "not-matched-by-convention-000",
  })
  const out = redact(
    "key sk-serper-0123456789 token 123456:AA-telegram-token secret hunter2-long-enough port 4626 plain not-matched-by-convention-000",
  )
  assert.ok(!out.includes("sk-serper-0123456789"))
  assert.ok(!out.includes("123456:AA-telegram-token"))
  assert.ok(!out.includes("hunter2-long-enough"))
  assert.ok(out.includes("[redacted SERPER_API_KEY, 20 chars]"), "the mark names the credential and counts its chars")
  assert.ok(out.includes("4626"), "short generic values never scrub")
  assert.ok(out.includes("not-matched-by-convention-000"), "names outside the convention never scrub")
})

test("a secret containing another secret scrubs whole: longest value first", () => {
  const redact = buildRedactor({
    OUTER_API_KEY: "prefix-inner-secret-value-suffix",
    INNER_SECRET: "inner-secret-value",
  })
  const out = redact("both: prefix-inner-secret-value-suffix and inner-secret-value")
  assert.ok(out.includes("[redacted OUTER_API_KEY, 32 chars]"))
  assert.ok(out.includes("[redacted INNER_SECRET, 18 chars]"))
  assert.ok(!out.includes("inner-secret-value"))
})

test("with no matching environment the redactor is identity", () => {
  const redact = buildRedactor({ HOME: "/home/user", PATH: "/usr/bin" })
  assert.equal(redact("untouched text"), "untouched text")
})
