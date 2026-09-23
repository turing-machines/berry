import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, statSync, copyFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SealedFileSecrets } from "../adapters/secrets/sealed-file.ts"
import { KeyFileCustody } from "../adapters/secrets/key-file-custody.ts"
import { Secrets } from "../world/secrets.ts"
import { Learned } from "./secrets-conformance.ts"

const VALUE = "sk-live-canary-7f3a9c2e1d0b4a58"
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), "berry-sealed-"))
  const key = join(root, "secrets.key"), dir = join(root, "secrets")
  return { root, key, dir, store: (context = "machine-a", keyPath = key) => new SealedFileSecrets(dir, new KeyFileCustody(keyPath), context) }
}
const files = (root: string): readonly string[] => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))

test("no byte of a value stands on disk: not raw, not base64, not hex, not JSON-escaped", async () => {
  const f = fresh()
  await new Secrets(f.store(), new Learned(), () => "2026-09-24T00:00:00.000Z").put("CANARY_KEY", VALUE, ["exec"])
  const needles = [VALUE, Buffer.from(VALUE).toString("base64"), Buffer.from(VALUE).toString("hex"), JSON.stringify(VALUE).slice(1, -1), VALUE.slice(0, 12)]
  for (const file of files(f.root)) {
    const bytes = readFileSync(file)
    for (const needle of needles) assert.ok(!bytes.includes(needle), `${file} holds no form of the value (${needle.slice(0, 6)}…)`)
  }
  for (const file of files(f.root)) assert.equal(statSync(file).mode & 0o077, 0, `${file} is its owner's alone`)
  assert.equal(statSync(f.dir).mode & 0o077, 0, "and so is the store's directory")
  assert.equal(await f.store().read("CANARY_KEY"), VALUE, "a new process with the same custody opens it")
})

test("another custody or another machine cannot open the store, and says so without a value", async () => {
  const f = fresh()
  await f.store().write({ name: "CANARY_KEY", uses: ["exec"], hint: "4a58", updated: "t" }, VALUE)
  await assert.rejects(f.store("machine-a", join(f.root, "other.key")).read("CANARY_KEY"), (error: Error) => /key-file key custody cannot open/.test(error.message) && !error.message.includes(VALUE))
  await assert.rejects(f.store("machine-b").read("CANARY_KEY"), (error: Error) => /cannot open/.test(error.message))
})

test("a sealed file carried to another name, or an entry whose uses were widened on disk, does not open", async () => {
  const f = fresh()
  const store = f.store()
  await store.write({ name: "WEB_KEY", uses: ["https://api.example.com"], hint: "4a58", updated: "t" }, VALUE)
  const path = join(f.dir, "WEB_KEY.sealed")
  const held = JSON.parse(readFileSync(path, "utf8")) as { entry: { uses: string[] } }
  writeFileSync(path, JSON.stringify({ ...held, entry: { ...held.entry, uses: ["https://api.example.com", "exec"] } }))
  await assert.rejects(store.read("WEB_KEY"), (error: Error) => /does not open for this machine, this name and these uses/.test(error.message))
  writeFileSync(path, JSON.stringify(held))
  assert.equal(await store.read("WEB_KEY"), VALUE, "restored, it opens")
  copyFileSync(path, join(f.dir, "OTHER_KEY.sealed"))
  await assert.rejects(store.read("OTHER_KEY"), /another secret's entry/)
  const moved = { ...held, entry: { ...held.entry, name: "OTHER_KEY" } }
  writeFileSync(join(f.dir, "OTHER_KEY.sealed"), JSON.stringify(moved))
  await assert.rejects(store.read("OTHER_KEY"), /does not open/, "renaming the entry too does not open the seal")
})

test("a write interrupted before its rename leaves the old value, and its stray file is never read", async () => {
  const f = fresh()
  const store = f.store()
  await store.write({ name: "ROTATED_KEY", uses: ["exec"], hint: "0001", updated: "t" }, "old-value-00000001")
  writeFileSync(join(f.dir, "ROTATED_KEY.sealed.tmp-deadbeefcafe"), "{\"half\":")
  assert.equal(await store.read("ROTATED_KEY"), "old-value-00000001")
  assert.deepEqual((await store.list()).map(entry => entry.name), ["ROTATED_KEY"])
})

test("deleting the data key shreds every value at once", async () => {
  const f = fresh()
  const store = f.store()
  await store.write({ name: "SHRED_KEY", uses: ["exec"], hint: "0001", updated: "t" }, "shredded-value-01")
  rmSync(join(f.dir, "data-key"))
  await assert.rejects(f.store().read("SHRED_KEY"), /no data key/)
})

test("two stores racing to make the data key keep one: nothing the first sealed is orphaned", async () => {
  const f = fresh()
  const [a, b] = [f.store(), f.store()]
  await Promise.all([a.write({ name: "A_KEY", uses: ["exec"], hint: "0001", updated: "t" }, "a-value-00000001"), b.write({ name: "B_KEY", uses: ["exec"], hint: "0002", updated: "t" }, "b-value-00000002")])
  const reader = f.store()
  assert.equal(await reader.read("A_KEY"), "a-value-00000001")
  assert.equal(await reader.read("B_KEY"), "b-value-00000002")
})
