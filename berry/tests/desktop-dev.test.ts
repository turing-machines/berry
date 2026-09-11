import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"

const { devTargets } = createRequire(import.meta.url)("../clients/desktop/dev-target.cjs")
test("the Desktop Cloud harness is explicit, loopback-only and separate from the normal target", () => {
  assert.equal(devTargets(["Berry.exe"]), undefined)
  assert.deepEqual(devTargets(["--berry-dev-cloud=http://127.0.0.1:8788", "--berry-dev-machine=http://127.0.0.1:8789"]), { cloud: "http://127.0.0.1:8788", machine: "http://127.0.0.1:8789" })
  for (const target of ["https://example.com", "http://evil.example", "http://127.0.0.1:8788/other", "http://user@localhost", "file:///tmp/index.html", "http://localhost?token=x"]) {
    assert.throws(() => devTargets([`--berry-dev-cloud=${target}`, "--berry-dev-machine=http://localhost:8789"]))
  }
  assert.throws(() => devTargets(["--berry-dev-cloud=http://localhost:8788", "--berry-dev-cloud=http://localhost:8789"]))
  assert.throws(() => devTargets(["--berry-dev-cloud=http://localhost:8788"]))
  assert.throws(() => devTargets(["--berry-dev-cloud=http://localhost:8788", "--berry-dev-machine=http://localhost:8788"]))
})
