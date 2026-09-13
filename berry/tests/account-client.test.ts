import assert from "node:assert/strict"
import test from "node:test"
import { authError, desktopCallback } from "../clients/app/src/account-client.ts"

test("auth errors explain credentials, duplicate accounts, expiry and service failures without leaking vendor validation", () => {
  assert.match(authError(401, { code: "INVALID_EMAIL_OR_PASSWORD" }), /email or password is incorrect/)
  assert.match(authError(422, { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }), /Sign in instead/)
  assert.match(authError(400, { code: "INVALID_TOKEN" }), /expired/)
  assert.match(authError(429, {}), /Too many attempts/)
  assert.match(authError(503, {}), /temporarily unavailable/)
  assert.equal(authError(400, {}), "Check the entered information and try again.")
})

test("Desktop return accepts only a canonical loopback callback, never a remote token destination", () => {
  assert.equal(desktopCallback(null), undefined)
  const path = `/complete/${"a".repeat(43)}`
  assert.equal(desktopCallback(`http://127.0.0.1:54321${path}`)!.port, "54321")
  for (const url of [`https://evil.test${path}`, `http://localhost:54321${path}`, `http://127.0.0.1:80${path}`, `http://127.0.0.1:54321${path}?token=x`, `http://user@127.0.0.1:54321${path}`, `http://127.0.0.1:54321${path}#x`, "http://127.0.0.1:54321/other"]) assert.throws(() => desktopCallback(url))
})
