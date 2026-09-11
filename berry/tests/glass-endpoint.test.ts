import assert from "node:assert/strict"
import test from "node:test"
import { defaultEndpoint } from "../clients/app/src/endpoint.ts"

test("one Glass build accepts a deployment endpoint while standalone keeps its local default", () => {
  assert.equal(defaultEndpoint(), "http://localhost:8787")
  assert.equal(defaultEndpoint("/", "https://cloud.example.com/"), "https://cloud.example.com")
  assert.equal(defaultEndpoint("/machine/abc/", "https://cloud.example.com/"), "https://cloud.example.com/machine/abc")
  for (const hint of ["javascript:alert(1)", "https://user:token@example.com", "https://example.com/?token=bad", "https://example.com/#bad"]) {
    assert.throws(() => defaultEndpoint(hint), /HTTP\(S\)/)
  }
})
