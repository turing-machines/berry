import assert from "node:assert/strict"
import test from "node:test"
import { sessionBearer } from "../clients/app/src/session-bearer.ts"

test("the phone shows its sign-in as the signed session token alone, read out of the vendor client's cookie text", () => {
  assert.equal(sessionBearer("; better-auth.session_token=abc123.sig%2Bnature%3D; better-auth.session_data=eyJ4Ijoi"), "abc123.sig%2Bnature%3D")
  assert.equal(sessionBearer("__Secure-better-auth.session_token=abc.def%3D"), "abc.def%3D", "the same cookie under HTTPS")
  assert.equal(sessionBearer("better-auth.session_data=abc.def; other=1"), undefined, "no other cookie stands in for the session")
  assert.equal(sessionBearer("better-auth.session_token=unsigned"), undefined, "an unsigned value is no credential: the edge requires the signature")
  for (const absent of [undefined, null, ""]) assert.equal(sessionBearer(absent), undefined)
})
