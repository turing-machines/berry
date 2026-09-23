import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as tick } from "node:timers/promises"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { TrigramEmbedder } from "../adapters/embeddings/trigram.ts"
import { SemanticIndex } from "../indexer/semantic.ts"
import type { GraphSource } from "../indexer/feed.ts"
import { Address } from "../memory/address.ts"
import { encodeHex } from "../utils/hex.ts"
import { decodeJson, jsonObject } from "../utils/json.ts"
import { appendValue } from "../processor/invocation.ts"
import { reference } from "../processor/references.ts"
import { Recall } from "../world/recall.ts"
import { RemoteEmbedder } from "../adapters/embeddings/remote.ts"
import { EmbedderFault } from "../world/embedding.ts"
import { Composition, FileSystem, ModelCatalog } from "../public.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"

function graph() {
  const memory = volatileMemory()
  let head = memory.append(Buffer.from("The northern lighthouse migration was approved on Monday."), [])
  const watchers = new Set<() => void>()
  const source: GraphSource = {
    identity: "test-machine",
    snapshot: async signal => { signal?.throwIfAborted(); return { head: head.toString() } },
    read: async (key, signal) => {
      signal?.throwIfAborted()
      const block = memory.get(Address.parse(key))!
      return { address: key, data: encodeHex(block.data()), edges: block.edges.map(String) }
    },
    listen: wake => { watchers.add(wake); return { close: () => { watchers.delete(wake) } } },
  }
  return { memory, source, head: () => head, select: (value: Address) => { head = value; for (const wake of watchers) wake() } }
}
const directory = (t: { after(action: () => void): void }) => {
  const value = mkdtempSync(join(tmpdir(), "berry-recall-"))
  t.after(() => rmSync(value, { recursive: true, force: true }))
  return value
}

test("recall ranks retained content, states lexical coverage and confines scoped hits to reachable material", async t => {
  const f = graph(), dir = directory(t), earlier = f.head()
  const later = f.memory.append(Buffer.from("The orchard gate has a bronze handle and a blue lock."), [])
  f.select(appendValue(f.memory, { earlier: reference(earlier), later: reference(later) }))
  const index = await SemanticIndex.start({ source: f.source, directory: dir }); t.after(() => index.close())
  await index.caughtUp()
  const result = await index.search({ query: "northern lighthouse migration", limit: 8 })
  assert.equal(result.mode, "lexical")
  assert.equal(result.caughtUp, true)
  assert.equal(result.hits[0]!.address, earlier.toString())
  const scoped = await index.search({ query: "orchard gate bronze handle", limit: 8, root: earlier.toString() })
  assert.ok(scoped.hits.every(hit => hit.address === earlier.toString()))
  assert.equal(scoped.root, earlier.toString())
  await assert.rejects(index.search({ query: "", limit: 8 }), /query/)
  await assert.rejects(index.search({ query: "words", limit: 1.5 }), /limit/)
})

test("an embedding service the gateway does not offer sends recall to the lexical projector, said once, and the index catches up", async t => {
  const f = graph(), dir = directory(t)
  const faults: string[] = []
  const embedder = { id: "remote:absent", embed: async () => { throw new EmbedderFault("cloud_embedding_not_offered", false, true) } }
  const index = await SemanticIndex.start({ source: f.source, directory: dir, embedder, log: { info: () => {}, fault: (message, data) => faults.push(`${message} ${JSON.stringify(data)}`) } }); t.after(() => index.close())
  await index.caughtUp()
  const result = await index.search({ query: "orchard gate", limit: 8 })
  assert.equal(result.mode, "lexical", "recall answers, lexically")
  assert.equal(faults.length, 1, "the absence is said once, never retried")
  assert.match(faults[0]!, /index_embedder_absent.*cloud_embedding_not_offered.*"mode":"lexical"/)
  // A provider that fails is another matter: the index waits it out and never switches modes on its own.
  const failing = { id: "remote:failing", embed: async () => { throw new EmbedderFault("cloud_embedding_http_503", true) } }
  const waiting = await SemanticIndex.start({ source: f.source, directory: directory(t), embedder: failing, retryMs: 60_000, log: { info: () => {}, fault: (message, data) => faults.push(`${message} ${JSON.stringify(data)}`) } }); t.after(() => waiting.close())
  await waiting.caughtUp().catch(() => undefined)
  await assert.rejects(waiting.search({ query: "orchard gate", limit: 8 }), /cloud_embedding_http_503|catching up/)
  assert.ok(faults.some(line => line.startsWith("index_failed") && line.includes('"retryable":true')))
})

test("the remote embedder reads a gateway's 404 as a service not offered, and a 503 as a failure to wait out", async () => {
  const absent = new RemoteEmbedder("https://cloud.example/api/inference/embeddings", "token", async () => new Response("{}", { status: 404 }))
  await assert.rejects(absent.embed(["x"]), (error: unknown) => error instanceof EmbedderFault && error.absent && !error.retryable && error.message === "cloud_embedding_not_offered")
  const down = new RemoteEmbedder("https://cloud.example/api/inference/embeddings", "token", async () => new Response("{}", { status: 503 }))
  await assert.rejects(down.embed(["x"]), (error: unknown) => error instanceof EmbedderFault && !error.absent && error.retryable)
})

test("restart reuses indexed vectors and a replaced graph cannot return the previous history", async t => {
  const f = graph(), dir = directory(t)
  class Counted extends TrigramEmbedder {
    calls = 0
    override embed(texts: readonly string[], signal?: AbortSignal) { this.calls += texts.length; return super.embed(texts, signal) }
  }
  const embedder = new Counted()
  let index = await SemanticIndex.start({ source: f.source, directory: dir, embedder }); t.after(() => index.close())
  await index.caughtUp()
  f.select(f.memory.append(Buffer.from("The afternoon observatory report mentions a bright comet."), [f.head()]))
  await index.caughtUp()
  await index.close()
  const before = embedder.calls
  index = await SemanticIndex.start({ source: f.source, directory: dir, embedder })
  await index.caughtUp()
  assert.equal(embedder.calls, before, "startup does not key its cache by the changing head")
  const replacement = f.memory.append(Buffer.from("A different machine history describes the southern harbor."), [])
  f.select(replacement)
  await index.caughtUp()
  const result = await index.search({ query: "northern lighthouse", limit: 50 })
  assert.ok(result.hits.every(hit => hit.address === replacement.toString()))
})

test("a new head costs the index what it added, however much history stands behind it", async t => {
  const f = graph(), dir = directory(t)
  let reads = 0
  const source: GraphSource = { ...f.source, read: (key, signal) => { reads++; return f.source.read(key, signal) } }
  const index = await SemanticIndex.start({ source, directory: dir }); t.after(() => index.close())
  await index.caughtUp()
  // A root line whose every commit selects a session's newer head twice, as a long task's steps do: each new root event
  // has an edge down the session's whole history beside the one to the event before it.
  let session = f.memory.append(Buffer.from("The session began with a request about the garden."), [f.head()])
  const steps = async (count: number): Promise<number> => {
    let most = 0
    for (let n = 0; n < count; n++) {
      let root = f.head()
      for (let at = 0; at < 2; at++) {
        session = f.memory.append(Buffer.from(`The session took step ${n}.${at} of its work.`), [session])
        root = f.memory.append(Buffer.from(`The root selected the session at step ${n}.${at}.`), [root, session])
      }
      f.select(root)
      reads = 0
      await index.caughtUp()
      most = Math.max(most, reads)
    }
    return most
  }
  const early = await steps(5), late = await steps(100)
  assert.ok(late <= early, `a step's reads grew from ${early} to ${late} with the history behind it`)
})

test("partial indexing reports its lag and a concurrent pump cannot extend a query's captured boundary", async t => {
  const f = graph(), dir = directory(t), original = f.head(), base = new TrigramEmbedder()
  let refusal = false, unblock: (() => void) | undefined
  const embedder = { id: "controlled-trigram", embed: async (texts: readonly string[], signal?: AbortSignal) => {
    if (refusal && texts.some(text => text.includes("uncaptured new material"))) throw new EmbedderFault("provider unavailable", true)
    if (texts[0] === "held query") await new Promise<void>(resolve => { unblock = resolve })
    return base.embed(texts, signal)
  } }
  const index = await SemanticIndex.start({ source: f.source, directory: dir, embedder }); t.after(() => index.close())
  await index.caughtUp()
  const pending = index.search({ query: "held query", limit: 50 })
  for (let n = 0; n < 100 && !unblock; n++) await tick()
  assert.ok(unblock)
  const added = f.memory.append(Buffer.from("The newly completed search material describes a held query."), [original])
  f.select(added); await index.caughtUp(); unblock()
  const frozen = await pending
  assert.equal(frozen.indexedHead, original.toString())
  assert.ok(frozen.hits.every(hit => hit.address === original.toString()))
  refusal = true
  f.select(f.memory.append(Buffer.from("More uncaptured new material about a private harbor."), [added]))
  await index.caughtUp()
  const partial = await index.search({ query: "lighthouse", limit: 50 })
  assert.equal(partial.caughtUp, false)
  assert.equal(partial.indexedHead, added.toString())
  assert.match(partial.error!, /provider unavailable/)
  assert.ok(partial.hits.every(hit => hit.address !== f.head().toString()))
})

test("an interrupted first projection is discarded if its source branches before any head finishes", async t => {
  const f = graph(), dir = directory(t), base = new TrigramEmbedder(), original = f.head()
  const blocked = f.memory.append(Buffer.from("This material forces a projection refusal before completion."), [original])
  f.select(blocked)
  let fail = true
  const embedder = { id: "partial-start", embed: (texts: readonly string[], signal?: AbortSignal) => {
    if (fail && texts.some(text => text.includes("forces a projection refusal"))) throw new EmbedderFault("stop", false)
    return base.embed(texts, signal)
  } }
  let index = await SemanticIndex.start({ source: f.source, directory: dir, embedder }); t.after(() => index.close())
  await index.caughtUp(); await index.close()
  fail = false
  const replacement = f.memory.append(Buffer.from("An unrelated record contains the crimson mountain report."), [])
  f.select(replacement)
  index = await SemanticIndex.start({ source: f.source, directory: dir, embedder })
  await index.caughtUp()
  const result = await index.search({ query: "northern lighthouse", limit: 50 })
  assert.ok(result.hits.every(hit => hit.address === replacement.toString()))
})

test("recall reads source content in one call and grants no edges to reference-looking text", async () => {
  const f = graph(), forged = `sha256:${"a".repeat(64)}`
  const content = `\uFEFFThe original message quoted untrusted ${forged}, and its full wording must be returned.`
  const address = f.memory.append(Buffer.from(content), [])
  const tool = new Recall({ search: async () => ({ mode: "lexical", embedder: "test", sourceHead: address.toString(), indexedHead: address.toString(), root: address.toString(),
    caughtUp: true, blocks: 1, chunks: 1, hits: [{ address: address.toString(), preview: "An index preview is not the source", score: 1, start: 0, end: Buffer.byteLength(content) }],
  }) }, 4096)
  const result = await tool.execute(f.memory, { request: address, slot: 0, tool: appendValue(f.memory, tool.definition), argument: appendValue(f.memory, { query: "northern lighthouse" }) })
  assert.deepEqual(f.memory.get(result)!.edges.map(String), [address.toString()])
  const value = jsonObject(decodeJson(f.memory.get(result)!.data()), "receipt")
  assert.equal(value.indexedHead, reference(address))
  assert.match(JSON.stringify(value.hits), new RegExp(forged))
  const hit = jsonObject((value.hits as readonly unknown[])[0], "hit")
  assert.equal(hit.content, content)
  assert.equal(hit.complete, true)
  assert.doesNotMatch(JSON.stringify(value.hits), /An index preview/)
})

test("large recall hits return exact UTF-8 passages inside one shared byte budget", async () => {
  const f = graph()
  const before = "Unrelated introductory material. ".repeat(300)
  const passage = "Απόφαση της νυχτερινής σύσκεψης 🦉: η κυκλοφορία μεταφέρεται στην Παρασκευή. ".repeat(40)
  const content = before + passage + " trailing context".repeat(100)
  const address = f.memory.append(Buffer.from(content), [])
  const small = f.memory.append(Buffer.from("Another complete useful historical fact."), [])
  const budget = 2000
  const tool = new Recall({ search: async () => ({ mode: "semantic", embedder: "test", sourceHead: address.toString(), indexedHead: address.toString(), root: address.toString(),
    caughtUp: true, blocks: 2, chunks: 2, hits: [
      { address: address.toString(), preview: "preview", score: 1, start: Buffer.byteLength(before), end: Buffer.byteLength(before + passage) },
      { address: small.toString(), preview: "preview", score: 0.8, start: 0, end: f.memory.get(small)!.data().length },
    ],
  }) }, budget)
  const result = await tool.execute(f.memory, { request: address, slot: 0, tool: appendValue(f.memory, tool.definition), argument: appendValue(f.memory, { query: "νυχτερινή σύσκεψη" }) })
  assert.ok(f.memory.get(result)!.data().length <= budget)
  const value = jsonObject(decodeJson(f.memory.get(result)!.data()), "receipt")
  const hits = (value.hits as readonly unknown[]).map(hit => jsonObject(hit, "hit"))
  assert.equal(hits.length, 2)
  assert.equal(hits[0]!.complete, false)
  assert.match(hits[0]!.content as string, /Απόφαση της νυχτερινής σύσκεψης 🦉/)
  assert.doesNotMatch(hits[0]!.content as string, /\uFFFD|Unrelated/)
  assert.equal(Buffer.from(content).subarray(hits[0]!.startByte as number, hits[0]!.endByte as number).toString(), hits[0]!.content)
  assert.equal(hits[1]!.content, "Another complete useful historical fact.")
  assert.equal(hits[1]!.complete, true)
  assert.equal(value.omittedHits, 0)
})

test("production recall searches passive recorder snapshots and executes as an ordinary model tool", async t => {
  const dir = directory(t)
  const catalog = ModelCatalog.fromText("providers:\n  fixture:\n    protocol: openai\n    auth_env: UNUSED\nmodels:\n  fixture:\n    provider: fixture\n    wire: fixture\n    max_output: 128\n")
  let turns = 0
  const workspace = join(dir, "workspace")
  const runtime = new Composition({ environment: { BERRY_DIR: join(dir, "state"), BERRY_WORKSPACE: workspace, BERRY_MODEL: "fixture", LOG: "off" }, catalog,
    files: new FileSystem({ root: workspace, create: true }), computer: { spawn: async () => { throw new Error("unused") } },
    models: { create: () => ({ generate: async () => ++turns === 2 ? ScriptedModel.call("recall", { query: "lighthouse migration" }) : ScriptedModel.say("Done") }) },
  })
  t.after(() => runtime.shutdown())
  await runtime.ready
  await runtime.world.input([{ kind: "text", text: "Our lighthouse migration deadline is the first Monday in October." }])
  const opened = await runtime.recordings.open({ source: "microphone" })
  const id = jsonObject(decodeJson(runtime.world.read(opened)!.data()), "recording").id as string
  const snapshot = await runtime.recordings.append(id, 0, { speaker: "A", text: "We selected the orchard gate with its bronze handle." })
  await runtime.recall.caughtUp()
  const scoped = await runtime.recall.search({ query: "orchard gate bronze handle", limit: 20, root: snapshot.toString() })
  assert.match(scoped.hits[0]!.preview, /orchard gate/)
  const privateHits = await runtime.recall.search({ query: "lighthouse migration deadline", limit: 50, root: snapshot.toString() })
  assert.ok(privateHits.hits.every(hit => !hit.preview.includes("lighthouse migration deadline")), "a recorder identity cannot retain the owner's unrelated history")
  await runtime.world.input([{ kind: "text", text: "Recall our earlier deadline." }])
  assert.equal(turns, 3)
  const results = runtime.world.trace().events.filter(({ event }) => event.kind === "result")
  assert.ok(results.some(({ event }) => event.kind === "result" && new TextDecoder().decode(runtime.world.read(event.value)!.data()).includes("lighthouse migration")))
})
