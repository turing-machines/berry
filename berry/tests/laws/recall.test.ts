import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { startHttp } from "../../server/http.ts"
import type { Embed } from "../../indexer/embed.ts"
import { trigramEmbed } from "../../indexer/embed.ts"
import { Sidecar } from "../../indexer/sidecar.ts"
import { chunksOf, indexTextOf } from "../../indexer/feed.ts"
import { startRecall } from "../../indexer/serve.ts"

/**
 * §21 Recall — the projection beside the record: it reads the machine's
 * own doors (never the store's private log), keeps a derived sidecar
 * scoped to card × line, and answers by meaning; the instrument is seed
 * content and the waist gains nothing. Degradation is honest at every
 * seam: /health states coverage, a dead door or embedder is a stated
 * error, and the tool teaches the road when nothing listens.
 */

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class OnceModel implements Model {
  generate(): AsyncIterable<ModelEvent> {
    return (async function* () {
      yield { kind: "text", delta: "noted, filing that away" } as ModelEvent
      yield { kind: "end", carry: null, usage: null } as ModelEvent
    })()
  }
}

const machineRig = async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity of the machine under recall — long enough to index" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  const door = `http://127.0.0.1:${http.port}`
  const send = async (text: string) => {
    const answer = await fetch(`${door}/send`, { method: "POST", body: JSON.stringify({ text }) })
    assert.equal(answer.status, 202)
    await machine.quiesce()
  }
  return { records, blobs, machine, http, door, send, root }
}

/** A counting card: resume-versus-rebuild is visible as inference. */
const counted = (inner: Embed): Embed & { calls: string[] } => {
  const calls: string[] = []
  return {
    id: inner.id,
    calls,
    embed(texts) {
      calls.push(...texts)
      return inner.embed(texts)
    },
  }
}

test("§21 Recall end-to-end: door-fed indexing answers by meaning — words, results and text blobs; machine plumbing stays out", async () => {
  const r = await machineRig()
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-"))
  try {
    await r.send("the deploy key rotates every tuesday at dawn")
    await r.send("grocery list for the trip: apples, pears and a lantern")
    // a small text blob — notes a file write would land as bytes
    const raw = new TextEncoder().encode("meeting notes: the garden gate opens with the bronze handle")
    const blob = await r.blobs.put(raw)
    const descriptor = Block.create({
      type: BLOB_TYPE,
      payload: { blob, mediaType: "text/plain", size: raw.byteLength },
      provenance: { kind: "model", data: null },
      parents: [],
    })
    const at = await r.records.snapshot()
    const state = at.head(main)
    assert.ok(state !== undefined)
    await r.records.commit({ blocks: [descriptor], headChanges: [] })

    const recall = await startRecall({ door: r.door, dir, embed: trigramEmbed(), pollMs: 60_000 })
    try {
      await recall.caughtUp()
      const health = (await (await fetch(`${recall.url}/health`)).json()) as { total: number; cursor: number; indexed: number; embedder: string }
      assert.equal(health.embedder, "trigram-256")
      assert.ok(health.total > 0)
      assert.equal(health.cursor, health.total) // caught up: the gauge states it
      assert.ok(health.indexed > 0)

      const search = async (q: string) => (await (await fetch(`${recall.url}/search?q=${encodeURIComponent(q)}`)).json()) as { hits: { block: string; kind: string; at: number; glimpse: string; score: number }[] }
      const keys = await search("deploy key rotation schedule")
      assert.ok(keys.hits.length > 0)
      assert.ok(keys.hits[0]?.glimpse.includes("deploy key rotates")) // best match first, by meaning
      assert.equal(keys.hits[0]?.kind, "user")
      const gate = await search("garden gate bronze handle")
      assert.equal(gate.hits[0]?.block, descriptor.id) // a hit names a block the record serves
      assert.equal(gate.hits[0]?.kind, "blob")
      // machine plumbing stays out: no hit ever names the seed identity
      for (const q of ["identity of the machine under recall", "deploy key", "garden gate"]) {
        assert.ok((await search(q)).hits.every((hit) => hit.block !== r.root.id))
      }
      // the record door serves what recall addressed — the adoption road
      const served = await fetch(`${r.door}/block?block=${gate.hits[0]?.block}`)
      assert.equal(served.status, 200)
    } finally {
      await recall.close()
    }
  } finally {
    await r.http.close()
  }
})

test("§21 the checkpoint resumes — a restart embeds only what landed since, never the whole record again", async () => {
  const r = await machineRig()
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-"))
  try {
    await r.send("the first era of this record speaks of harbors and maps")
    const card = counted(trigramEmbed())
    const first = await startRecall({ door: r.door, dir, embed: card, pollMs: 60_000 })
    await first.caughtUp()
    await first.close()
    const embedded = card.calls.length
    assert.ok(embedded > 0)

    await r.send("a second era arrives carrying one new sentence about beacons")
    const again = await startRecall({ door: r.door, dir, embed: card, pollMs: 60_000 })
    try {
      await again.caughtUp()
      const fresh = card.calls.slice(embedded)
      assert.ok(fresh.length > 0)
      assert.ok(fresh.every((text) => !text.includes("harbors"))) // the old era rides the checkpoint, not the embedder
      const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { cursor: number }
      const health = (await (await fetch(`${again.url}/health`)).json()) as { total: number }
      assert.equal(meta.cursor, health.total) // the durable checkpoint stands at the tail
      const found = (await (await fetch(`${again.url}/search?q=beacons`)).json()) as { hits: { glimpse: string }[] }
      assert.ok(found.hits[0]?.glimpse.includes("beacons"))
    } finally {
      await again.close()
    }
  } finally {
    await r.http.close()
  }
})

test("§5.13/§21 the sidecar's scope is card × line: a changed embedder or a reset record wipes, never serves stale hits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-side-"))
  const v = Float32Array.from([1, 0])
  const one = Sidecar.open(dir, "trigram-256|line-a")
  one.add([{ id: "b:0", block: "b", kind: "user", at: 0, glimpse: "held", v }], 1)
  assert.equal(Sidecar.open(dir, "trigram-256|line-a").indexed, 1) // same identity: the index survives reopen
  assert.equal(Sidecar.open(dir, "tei:http://box|line-a").indexed, 0) // a new card is a new vector space
  const rescoped = Sidecar.open(dir, "trigram-256|line-b") // a reset machine is a fresh line (§5.13)
  assert.equal(rescoped.indexed, 0)
  assert.equal(rescoped.meta.cursor, 0) // the checkpoint dies with the space — never a stale resume
})

test("§21 the feed's tuning: words in, plumbing out — and the chunker is lossless at word boundaries", async () => {
  const door = "http://127.0.0.1:1" // never reached by these envelopes
  const text = async (payload: JsonValue, provenance = "user") =>
    indexTextOf({ id: "sha256:x", type: "message", payload, provenance: { kind: provenance }, at: 0 }, door)
  assert.equal(await text({ role: "user", parts: [{ kind: "text", text: "remember the bronze handle by the gate" }] }), "remember the bronze handle by the gate")
  assert.equal(await text({ role: "user", parts: [{ kind: "text", text: "too short" }] }), undefined) // below the noise floor
  assert.equal(await text({ role: "assistant", parts: [{ kind: "text", text: "the plan holds three long stages tonight" }] }, "model"), "the plan holds three long stages tonight")
  assert.equal(await text({ role: "user", parts: [{ kind: "json", value: { event: "click" } }] }), undefined) // acts are data, not prose
  assert.equal(await text({ role: "tool_call", tool: "bash", input: { command: "ls -la the long directory" } }, "model"), undefined) // calls are plumbing
  assert.equal(await text({ role: "tool_result", call: "sha256:y", status: "ok", parts: [{ kind: "text", text: "the program printed a long useful report" }] }, "machine"), undefined) // machine provenance stays out
  assert.equal(
    await indexTextOf({ id: "sha256:x", type: "process", payload: { event: "exit" }, provenance: { kind: "machine" }, at: 0 }, door),
    undefined,
  )
  const long = Array.from({ length: 700 }, (_, i) => `word${i}`).join(" ")
  const chunks = chunksOf(long)
  assert.ok(chunks.length > 1)
  assert.equal(chunks.join(""), long) // lossless: every byte competes somewhere
  assert.ok(chunks.slice(0, -1).every((piece) => piece.length <= 1500 && !piece.slice(-20).includes("word".repeat(2)))) // cut prefers a boundary
})

test("§21 honesty at every seam: a dead door and a failing embedder are stated on /health, never silent staleness", async () => {
  const r = await machineRig()
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-honest-"))
  const failing: Embed = {
    id: "trigram-256",
    embed: () => Promise.reject(new Error("card on fire")),
  }
  try {
    await r.send("a sentence the failing card will never hold")
    const recall = await startRecall({ door: r.door, dir, embed: failing, pollMs: 60_000 })
    try {
      await recall.caughtUp() // steady, not happy: blocked by the embedder
      const health = (await (await fetch(`${recall.url}/health`)).json()) as { embedError?: string; cursor: number }
      assert.ok(health.embedError?.includes("card on fire"))
      assert.equal(health.cursor, 0) // the checkpoint never advances past unembedded text
      const refused = await fetch(`${recall.url}/search?q=anything`)
      assert.equal(refused.status, 502) // a query needs the card; the fault names it
    } finally {
      await recall.close()
    }
    await r.http.close()
    const orphan = await startRecall({ door: r.door, dir, embed: trigramEmbed(), pollMs: 60_000 })
    try {
      await orphan.caughtUp()
      const health = (await (await fetch(`${orphan.url}/health`)).json()) as { doorError?: string }
      assert.ok(typeof health.doorError === "string" && health.doorError.length > 0) // the dead door is a stated fact
    } finally {
      await orphan.close()
    }
  } finally {
    await r.http.close().catch(() => undefined)
  }
})

test("§10.7/§21 the projection LISTENS, never spins: a landing wakes the pump through the notice stream — the safety poll never fires", async () => {
  const r = await machineRig()
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-wake-"))
  try {
    // the safety interval is far beyond the test's life: any indexing
    // observed below was woken by /events, not by polling
    const recall = await startRecall({ door: r.door, dir, embed: trigramEmbed(), pollMs: 600_000 })
    try {
      await recall.caughtUp()
      await r.send("the comet returns over the observatory tonight")
      const deadline = Date.now() + 5_000
      for (;;) {
        const found = (await (await fetch(`${recall.url}/search?q=comet observatory`)).json()) as { hits: { glimpse: string }[] }
        if (found.hits[0]?.glimpse.includes("comet")) break
        assert.ok(Date.now() < deadline, "the notice stream never woke the pump")
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    } finally {
      await recall.close()
    }
  } finally {
    await r.http.close()
  }
})

// ── the instrument: the seed tool speaks to the service ──────────────

const TOOL = new URL("../../seed/tools/recall/main", import.meta.url).pathname

const runTool = (input: unknown, url: string): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [TOOL], { env: { ...process.env, RECALL_URL: url }, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (data: Buffer) => (stdout += data.toString("utf8")))
    child.stderr.on("data", (data: Buffer) => (stderr += data.toString("utf8")))
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(JSON.stringify(input))
  })

test("§21 the recall instrument prints addresses with glimpses and teaches the adoption road", async () => {
  const r = await machineRig()
  const dir = await mkdtemp(join(tmpdir(), "berry-recall-tool-"))
  try {
    await r.send("the winter migration passes the northern lighthouse")
    const recall = await startRecall({ door: r.door, dir, embed: trigramEmbed(), pollMs: 60_000 })
    try {
      await recall.caughtUp()
      const answer = await runTool({ query: "northern lighthouse migration" }, recall.url)
      assert.equal(answer.code, 0)
      assert.match(answer.stdout, /\[sha256:[0-9a-f]{64}\] user #\d+ \(\d\.\d\d\) — .*lighthouse/) // an address, its kind, its place, its glimpse
      assert.ok(answer.stdout.includes("sys_load")) // recall returns addresses; the record returns content
    } finally {
      await recall.close()
    }
  } finally {
    await r.http.close()
  }
})

test("§21 the instrument fails honestly: nothing listening is named as such, with the degraded road stated", async () => {
  // a port that just stopped listening — closed for real, never a
  // fetch-spec "bad port" that refuses before the socket
  const { createServer } = await import("node:net")
  const freed = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port
      server.close(() => resolve(port))
    })
  })
  const silent = await runTool({ query: "anything" }, `http://127.0.0.1:${freed}`)
  assert.equal(silent.code, 1)
  assert.ok(silent.stderr.includes("nothing listens"))
  assert.ok(silent.stderr.includes("sys_load")) // the degraded road rides in the refusal
  const empty = await runTool({}, `http://127.0.0.1:${freed}`)
  assert.equal(empty.code, 1)
  assert.ok(empty.stderr.includes("query")) // the missing parameter is taught before any network is touched
})
