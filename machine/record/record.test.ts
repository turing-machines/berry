import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import { Address } from "./address.ts"
import { Block } from "./block.ts"
import { canonicalBytes, canonicalText, parseCanonicalText } from "./canonical.ts"
import { Commit } from "./commit.ts"
import { exportClosure, importClosure } from "./export.ts"
import { closure, difference, referrers } from "./graph.ts"
import { Conflict, Record, type Committed } from "./record.ts"

const text = (value: string, edges: Address[] = []): Block => new Block(new TextEncoder().encode(value), edges)
const json = (value: Parameters<typeof canonicalBytes>[0], edges: Address[] = []): Block => new Block(canonicalBytes(value), edges)
const committed = (outcome: Committed | Conflict): Committed => {
  if (outcome instanceof Conflict) throw new Error(outcome.reason)
  return outcome
}

test("an address is the hash of a block's one canonical encoding", () => {
  const leaf = text("leaf")
  const a = text("root", [leaf.address, text("other").address])
  const b = text("root", [text("other").address, leaf.address, leaf.address])
  assert.ok(a.address.equals(b.address), "edges are a set: order and repetition do not change identity")
  assert.equal(Address.parse(a.address.toString()).toString(), a.address.toString())
  assert.ok(Block.decode(a.bytes()).equals(a))
  const unsorted = a.bytes()
  const first = unsorted.slice(4, 36)
  unsorted.set(unsorted.slice(36, 68), 4)
  unsorted.set(first, 36)
  assert.throws(() => Block.decode(unsorted), /canonical set/)
})

test("canonical JSON has one spelling and refuses any other", () => {
  assert.equal(canonicalText({ b: 1, a: [true, null, "x"], c: -0 }), '{"a":[true,null,"x"],"b":1,"c":0}')
  assert.throws(() => parseCanonicalText('{"b":1,"a":2}'), /not canonical/)
  assert.throws(() => parseCanonicalText('{"a": 1}'), /not canonical/)
  assert.throws(() => canonicalText("\ud800"), /unpaired surrogate/)
})

test("a commit names every address it moves as an edge and decodes only from its own encoding", () => {
  const value = text("value")
  const commit = new Commit(undefined, [{ head: "session/a", before: undefined, after: value.address }])
  assert.deepEqual(commit.block.edges.map(String), [value.address.toString()])
  assert.ok(Commit.decode(commit.block).address.equals(commit.address))
  assert.throws(() => Commit.decode(value), /not a commit|not canonical|JSON/)
  assert.throws(() => new Commit(undefined, [{ head: "x", before: value.address, after: value.address }]), /changes nothing/)
  assert.throws(() => new Commit(undefined, [{ head: "has space", before: undefined, after: value.address }]), /invalid head name/)
})

test("a commit moves several heads at once, or conflicts and changes nothing", () => {
  const record = Record.open(new MemoryStore())
  const a = json({ event: "a" })
  const b = json({ event: "b" }, [a.address])
  const first = committed(record.commit({ expected: undefined, moves: [{ head: "session/one", before: undefined, after: a.address }, { head: "inbox/two", before: undefined, after: b.address }], blocks: [a, b] }))
  assert.equal(first.sequence, 0)
  assert.ok(record.head("session/one")!.equals(a.address))
  assert.ok(record.head("inbox/two")!.equals(b.address))

  const stale = record.commit({ expected: undefined, moves: [{ head: "session/one", before: a.address, after: b.address }], blocks: [] })
  assert.ok(stale instanceof Conflict && /tip moved/.test(stale.reason))
  const wrongBefore = record.commit({ expected: record.tip, moves: [{ head: "session/one", before: b.address, after: a.address }], blocks: [] })
  assert.ok(wrongBefore instanceof Conflict && /head session\/one moved/.test(wrongBefore.reason))
  assert.equal(record.length, 1, "a conflict leaves the spine as it was")
})

test("an edge stands before the block that names it", () => {
  const record = Record.open(new MemoryStore())
  const later = text("later")
  const orphan = text("names the future", [later.address])
  assert.throws(() => record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: orphan.address }], blocks: [orphan, later] }), /does not stand before it/)
  const ok = committed(record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: orphan.address }], blocks: [later, orphan] }))
  assert.ok(record.has(later.address) && record.has(ok.commit.address))
})

test("the spine, heads and positions are derived again on open", () => {
  const store = new MemoryStore()
  const record = Record.open(store)
  const values = ["one", "two", "three"].map(value => json({ value }))
  let before: Address | undefined
  for (const value of values) {
    committed(record.commit({ expected: record.tip, moves: [{ head: "line", before, after: value.address }], blocks: [value] }))
    before = value.address
  }
  committed(record.commit({ expected: record.tip, moves: [{ head: "line", before, after: undefined }], blocks: [] }))
  const reopened = Record.open(store)
  assert.equal(reopened.length, 4)
  assert.equal(reopened.head("line"), undefined, "a removed head stays removed")
  assert.ok(reopened.tip!.equals(record.tip!))
  const second = reopened.commits()[1]!
  assert.deepEqual(reopened.commits(second.commit.address).map(entry => entry.sequence), [2, 3])
})

test("watchers see each durable commit, and a failing watcher does not undo it", () => {
  const reported: unknown[] = []
  const record = Record.open(new MemoryStore(), { onWatcherError: error => reported.push(error) })
  const seen: number[] = []
  const stop = record.watch(entry => seen.push(entry.sequence))
  const value = json({ n: 1 })
  committed(record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: value.address }], blocks: [value] }))
  stop()
  const next = json({ n: 2 })
  committed(record.commit({ expected: record.tip, moves: [{ head: "h", before: value.address, after: next.address }], blocks: [next] }))
  assert.deepEqual(seen, [0])

  let calls = 0
  record.watch(() => { calls++; throw new Error("watcher bug") })
  const third = json({ n: 3 })
  const outcome = committed(record.commit({ expected: record.tip, moves: [{ head: "h", before: next.address, after: third.address }], blocks: [third] }))
  assert.ok(record.tip!.equals(outcome.commit.address), "the commit stands although its watcher failed")
  assert.match(String(reported[0]), /watcher bug/, "the failure is reported, not lost")
  const fourth = json({ n: 4 })
  committed(record.commit({ expected: record.tip, moves: [{ head: "h", before: third.address, after: fourth.address }], blocks: [fourth] }))
  assert.equal(calls, 1, "a watcher that failed is no longer called")
})

test("graph operations derive from edges within a root, and an export verifies itself", () => {
  const record = Record.open(new MemoryStore())
  const leaf = text("leaf")
  const mid = text("mid", [leaf.address])
  const root = json({ root: true }, [mid.address, leaf.address])
  committed(record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: root.address }], blocks: [leaf, mid, root] }))
  assert.deepEqual(closure(record, root.address).map(block => block.address.toString()), [leaf, mid, root].map(block => block.address.toString()))
  assert.deepEqual([...referrers(record, root.address, leaf.address)].map(String).sort(), [mid.address, root.address].map(String).sort())
  assert.deepEqual(difference(record, mid.address, root.address).added.map(String), [root.address.toString()])

  const exported = exportClosure(record, root.address)
  const imported = importClosure(exported)
  assert.ok(imported.root.equals(root.address))
  assert.equal(imported.blocks.length, 3)
  // Altering a block inside the stream orphans its referrer's edge.
  const tampered = exported.slice()
  const leafEnd = 4 + leaf.bytes().length - 1
  tampered[leafEnd] = tampered[leafEnd]! ^ 1
  assert.throws(() => importClosure(tampered), /precedes its edge/)
  // Altering the root yields a different, self-consistent root. The record never reads meaning into data,
  // so the export cannot refuse it: the caller compares the root it receives with the root it expects.
  const reRooted = exported.slice()
  reRooted[reRooted.length - 1] = reRooted[reRooted.length - 1]! ^ 1
  assert.ok(!importClosure(reRooted).root.equals(root.address))
  assert.throws(() => importClosure(exported, address => address.equals(leaf.address)), /shunned/)
  const trailing = new Uint8Array(exported.length + 2)
  trailing.set(exported)
  assert.throws(() => importClosure(trailing))
})

test("scrub re-derives every stored address", () => {
  const record = Record.open(new MemoryStore())
  const value = json({ scrub: true })
  committed(record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: value.address }], blocks: [value] }))
  assert.equal(record.scrub(), 2)
})

test("opening after an index snapshot replays only the commits after it", () => {
  const store = new MemoryStore()
  const record = Record.open(store)
  const advance = (head: string, value: Parameters<typeof canonicalBytes>[0]): void => {
    const block = json(value)
    committed(record.commit({ expected: record.tip, moves: [{ head, before: record.head(head), after: block.address }], blocks: [block] }))
  }
  for (let n = 0; n < 100; n++) advance(`session/${n % 5}`, { n })
  committed(record.snapshot())
  for (let n = 100; n < 103; n++) advance("session/0", { n })

  let reads = 0
  const counting = { ...store, tip: () => store.tip(), read: (address: Address) => { reads++; return store.read(address) }, write: store.write.bind(store), addresses: () => store.addresses(), close: () => {} }
  const reopened = Record.open(counting)
  assert.ok(reads < 10, `open read ${reads} blocks for 3 commits after the snapshot`)
  assert.equal(reopened.length, 104)
  assert.deepEqual([...reopened.heads()].map(([name, value]) => [name, value.toString()]).sort(), [...record.heads()].map(([name, value]) => [name, value.toString()]).sort())

  const early = record.commits()[10]!
  assert.deepEqual(reopened.commits(early.commit.address).map(entry => entry.sequence).slice(0, 3), [11, 12, 13], "commits before the snapshot are read back on demand")
  assert.equal(reopened.commits().length, 104)
})

test("the index head is the record's own", () => {
  const record = Record.open(new MemoryStore())
  const value = json({ n: 1 })
  assert.throws(() => record.commit({ expected: undefined, moves: [{ head: "record:index", before: undefined, after: value.address }], blocks: [value] }), /record's own/)
  committed(record.commit({ expected: undefined, moves: [{ head: "h", before: undefined, after: value.address }], blocks: [value] }))
  const first = committed(record.snapshot())
  const previous = first.commit.moves.find(move => move.head === "record:index")!.after!
  committed(record.snapshot())
  const snapshot = record.get(record.head("record:index")!)!
  assert.ok(!snapshot.edges.some(edge => edge.equals(previous)), "a snapshot never reaches the previous one, so older snapshots stay collectable")
  assert.ok(!new TextDecoder().decode(snapshot.data()).includes("record:index"), "a snapshot never holds the index head")
})
