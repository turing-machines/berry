import assert from "node:assert/strict"
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { Address } from "../../machine/history/address.ts"
import { Block } from "../../machine/history/block.ts"
import { canonicalBytes } from "../../machine/history/canonical.ts"
import { Conflict, History, type Committed } from "../../machine/history/history.ts"
import { FileStore, WriterFenced } from "./file.ts"

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "berry-history-"))
  dirs.push(dir)
  return dir
}
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

const json = (value: Parameters<typeof canonicalBytes>[0], edges: Address[] = []): Block => new Block(canonicalBytes(value), edges)
const binary = (size: number, seed: number): Block => new Block(Uint8Array.from({ length: size }, (_, at) => (at * 31 + seed) & 0xff), [])
const committed = (outcome: Committed | Conflict): Committed => {
  if (outcome instanceof Conflict) throw new Error(outcome.reason)
  return outcome
}
const advance = (history: History, head: string, blocks: Block[]): Committed =>
  committed(history.commit({ expected: history.tip, moves: [{ head, before: history.head(head), after: blocks.at(-1)!.address }], blocks }))

test("the history survives close and open with its spine, heads and blocks", () => {
  const dir = fresh()
  const store = FileStore.open(dir)
  const history = History.open(store)
  const audio = binary(4096, 7)
  const event = json({ event: "heard", audio: audio.address.toString() }, [audio.address])
  advance(history, "session/a", [audio, event])
  advance(history, "session/a", [json({ event: "said" }, [event.address])])
  store.close()

  const reopened = History.open(FileStore.open(dir))
  assert.equal(reopened.length, 2)
  assert.ok(reopened.tip!.equals(history.tip!))
  assert.ok(reopened.get(audio.address)!.equals(audio))
  assert.equal(reopened.scrub(), 5)
})

test("canonical JSON blocks are readable lines; other bytes go to packs", () => {
  const dir = fresh()
  const store = FileStore.open(dir)
  const history = History.open(store)
  advance(history, "h", [binary(100, 1), json({ readable: "yes" })])
  store.close()
  const segment = readFileSync(join(dir, "segments", "000001.jsonl"), "utf8")
  const lines = segment.trim().split("\n").map(line => JSON.parse(line) as { data: unknown; commit?: boolean })
  assert.deepEqual(lines.map(line => line.commit === true), [false, true])
  assert.deepEqual(lines[0]!.data, { readable: "yes" })
  assert.equal(readdirSync(join(dir, "packs")).length, 1)
})

test("a torn tail after the last commit is cut back on open", () => {
  const dir = fresh()
  const store = FileStore.open(dir)
  const history = History.open(store)
  const kept = advance(history, "h", [json({ n: 1 })])
  store.close()
  appendFileSync(join(dir, "segments", "000001.jsonl"), '{"address":"00","edges":[],"da')
  appendFileSync(join(dir, "packs", "000001.pack"), Uint8Array.of(1, 2, 3))

  const reopenedStore = FileStore.open(dir)
  const reopened = History.open(reopenedStore)
  assert.ok(reopened.tip!.equals(kept.commit.address))
  advance(reopened, "h", [json({ n: 2 })])
  reopenedStore.close()
  assert.equal(History.open(FileStore.open(dir)).length, 2, "the history keeps appending after the cut")
})

test("damage before a later commit is a fault, never a silent cut", () => {
  const dir = fresh()
  const store = FileStore.open(dir)
  const history = History.open(store)
  advance(history, "h", [json({ n: 1 })])
  advance(history, "h", [json({ n: 2 })])
  store.close()
  const path = join(dir, "segments", "000001.jsonl")
  const lines = readFileSync(path, "utf8").split("\n")
  lines[0] = lines[0]!.replace('"n":1', '"n":9')
  writeFileSync(path, lines.join("\n"))
  assert.throws(() => FileStore.open(dir), /damaged/)
})

test("segments rotate only between commits, and the history reads across them", () => {
  const dir = fresh()
  const store = FileStore.open(dir, { limits: { segmentBytes: 400, packBytes: 1024 } })
  const history = History.open(store)
  for (let n = 0; n < 12; n++) advance(history, "h", [json({ n, padding: "x".repeat(40) }), binary(300, n)])
  store.close()
  assert.ok(readdirSync(join(dir, "segments")).length > 1)
  assert.ok(readdirSync(join(dir, "packs")).length > 1)
  const reopened = History.open(FileStore.open(dir, { limits: { segmentBytes: 400, packBytes: 1024 } }))
  assert.equal(reopened.length, 12)
  assert.equal(reopened.scrub(), 36)
})

test("one writer at a time: a newer writer fences the previous one out", () => {
  const dir = fresh()
  const first = FileStore.open(dir)
  const firstRecord = History.open(first)
  advance(firstRecord, "h", [json({ by: "first" })])

  const second = FileStore.open(dir)
  const secondRecord = History.open(second)
  assert.equal(secondRecord.length, 1)
  assert.throws(() => advance(firstRecord, "h", [json({ by: "first", late: true })]), WriterFenced)
  advance(secondRecord, "h", [json({ by: "second" })])
  first.close()
  second.close()

  const reopened = History.open(FileStore.open(dir, { mode: "reader" }))
  assert.equal(reopened.length, 2, "only the current writer's commits stand on the spine")
})

test("a reader never writes and never cuts the tail", () => {
  const dir = fresh()
  const writer = FileStore.open(dir)
  advance(History.open(writer), "h", [json({ n: 1 })])
  writer.close()
  const path = join(dir, "segments", "000001.jsonl")
  appendFileSync(path, '{"torn')
  const before = readFileSync(path).length
  const reader = FileStore.open(dir, { mode: "reader" })
  const history = History.open(reader)
  assert.equal(history.length, 1)
  assert.throws(() => advance(history, "h", [json({ n: 2 })]), /reader never writes/)
  assert.equal(readFileSync(path).length, before, "the torn tail waits for the writer")
  assert.throws(() => FileStore.open(join(dir, "absent"), { mode: "reader" }), /no history/)
})
