import assert from "node:assert/strict"
import test from "node:test"
import { createRequire } from "node:module"
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const { devTargets, desktopTarget } = createRequire(import.meta.url)("../clients/desktop/dev-target.cjs")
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

test("unpackaged Desktop restores the selected target; explicit standalone clears it", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-desktop-target-"))
  const file = join(directory, "development-target.json")
  try {
    assert.equal(desktopTarget(["Berry.exe"], file), undefined)
    assert.equal(existsSync(file), false)
    const expected = { cloud: "http://127.0.0.1:8788", machine: "http://127.0.0.1:8789" }
    const args = ["Berry.exe", `--berry-dev-cloud=${expected.cloud}`, `--berry-dev-machine=${expected.machine}`]
    assert.deepEqual(desktopTarget(args, file), expected)
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), expected)
    assert.deepEqual(desktopTarget(["Berry.exe"], file), expected)
    assert.equal(desktopTarget(["Berry.exe"], file, { packaged: true }), undefined, "release launch ignores a retained development target")
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), expected, "release launch preserves development settings")
    assert.deepEqual(desktopTarget(args, file, { packaged: true }), expected, "the development script can still explicitly select its stack")
    assert.throws(() => desktopTarget([...args, "--berry-standalone"], file))
    assert.throws(() => desktopTarget(["--berry-dev-cloud=http://evil.example", args[2]], file))
    assert.deepEqual(desktopTarget(["Berry.exe"], file), expected)
    assert.equal(desktopTarget(["Berry.exe", "--berry-standalone"], file), undefined)
    assert.equal(desktopTarget(["Berry.exe"], file), undefined)
    assert.equal(existsSync(file), false)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("Saved Desktop targets are validated before gaining native account authority", () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-desktop-target-"))
  const file = join(directory, "development-target.json")
  try {
    for (const target of [null, {}, { cloud: "https://evil.example", machine: "http://localhost:8789" }, { cloud: "http://localhost:8788", machine: "http://localhost:8788" }, { cloud: "http://localhost:8788", machine: "http://localhost:8789", token: "unexpected" }]) {
      writeFileSync(file, JSON.stringify(target))
      assert.throws(() => desktopTarget(["Berry.exe"], file))
      assert.equal(desktopTarget(["Berry.exe"], file, { packaged: true }), undefined)
    }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
