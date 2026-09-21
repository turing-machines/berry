import assert from "node:assert/strict"
import test from "node:test"
import { WorkspacePresentation, resolveDock } from "../clients/app/src/workspace-presentation.ts"
import type { TextStorage } from "../clients/app/src/text-storage.ts"

class Storage implements TextStorage {
  text: string | null = null
  fail = false
  async read() { return this.text }
  async write(text: string) { if (this.fail) throw new Error("disk full"); this.text = text }
}

test("a bare World connection remains editable without inventing persistent identity or restart readiness", async t => {
  const store = new WorkspacePresentation(undefined, "")
  t.after(() => store.close())
  await store.load()
  store.draft({ text: "In-memory input", attachments: [] })
  assert.equal(store.snapshot().draft.text, "In-memory input")
  assert.equal((await store.prepare()).ready, false)
  assert.equal(store.snapshot().locked, false)
})

test("workspace restart restores attachment bytes and graph references on a new runtime port", async t => {
  const storage = new Storage(), first = new WorkspacePresentation(storage, "generation")
  t.after(() => first.close())
  await first.load()
  const draft = { text: "Explain this document", attachments: [{ name: "report.pdf", mediaType: "application/pdf", data: "JVBERi0=" }] }
  first.draft(draft)
  first.dock({ kind: "media", index: 0, entries: [{ address: "abc", mediaType: "application/pdf", name: "report.pdf", uri: "http://127.0.0.1:123/data/abc" }] })
  first.scroll("root", { entry: "message-address", offset: 23 })
  assert.deepEqual(await first.prepare(), { ready: true })
  assert.ok(!storage.text!.includes("127.0.0.1"))
  first.draft({ text: "Must not race installation", attachments: [] })
  const second = new WorkspacePresentation(storage, "generation")
  t.after(() => second.close())
  await second.load()
  assert.deepEqual(second.snapshot().draft, draft)
  assert.deepEqual(second.snapshot().scroll.root, { entry: "message-address", offset: 23 })
  const dock = resolveDock(second.snapshot().dock, "http://127.0.0.1:456", address => `http://127.0.0.1:456/data/${address}`)
  assert.equal(dock.kind, "media")
  if (dock.kind === "media") assert.equal(dock.entries[0]!.uri, "http://127.0.0.1:456/data/abc")
})

test("pending user operations and failed storage never acknowledge restart readiness", async t => {
  const storage = new Storage(), store = new WorkspacePresentation(storage, "generation")
  t.after(() => store.close())
  await store.load()
  const done = store.begin()!
  assert.equal((await store.prepare()).ready, false)
  done(); done()
  store.draft({ text: "Keep this unsent", attachments: [] })
  storage.fail = true
  assert.equal((await store.prepare()).ready, false)
  assert.equal(store.snapshot().locked, false)
  assert.equal(store.snapshot().draft.text, "Keep this unsent")
  storage.fail = false
  assert.equal((await store.prepare()).ready, true)
  store.release()
  store.draft({ text: "Can keep editing", attachments: [] })
  await store.flush()
  assert.ok(storage.text!.includes("Can keep editing"))
})

test("reset supersedes in-flight storage writes and never restores an old generation", async t => {
  const storage = new Storage(), store = new WorkspacePresentation(storage, "old")
  t.after(() => store.close())
  await store.load()
  let finish!: () => void
  storage.write = text => new Promise(resolve => { finish = () => { storage.text = text; resolve() } })
  store.draft({ text: "Private draft", attachments: [] })
  const saving = store.flush()
  store.reset("new")
  finish()
  await new Promise(resolve => setImmediate(resolve))
  finish()
  await saving
  assert.equal(JSON.parse(storage.text!).generation, "new")
  assert.ok(!storage.text!.includes("Private draft"))
  storage.write = async text => { storage.text = text }
  const next = new WorkspacePresentation(storage, "new")
  t.after(() => next.close())
  await next.load()
  assert.equal(next.snapshot().draft.text, "")
})

test("a delayed initial read cannot restore content after reset", async t => {
  const storage = new Storage()
  let read!: (text: string) => void
  storage.read = () => new Promise(resolve => { read = resolve })
  const store = new WorkspacePresentation(storage, "old")
  t.after(() => store.close())
  const loading = store.load()
  store.reset("new")
  read(JSON.stringify({ version: 1, generation: "old", draft: { text: "Private old content", attachments: [] }, dock: { kind: "info", server: "" }, scroll: {} }))
  await loading
  assert.equal(store.snapshot().draft.text, "")
  assert.equal(store.snapshot().generation, "new")
})
