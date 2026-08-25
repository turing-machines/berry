import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { RecallTool } from "../adapters/recall.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import type { Embedder } from "../indexer/embed.ts"
import { EmbedderFault, TeiEmbedder, TrigramEmbedder } from "../indexer/embed.ts"
import { startSemanticIndex } from "../indexer/semantic.ts"
import { Machine, VolatileRoot } from "../machine.ts"
import { Memory } from "../memory/memory.ts"
import { BerryServer } from "../server/server.ts"
import type { WireMemoryEntry } from "../server/wire.ts"
import { World } from "../world/port.ts"
import { Tools } from "../world/tool.ts"

const LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

class CountingEmbedder implements Embedder {
  readonly id = "counted-trigram-256"
  readonly texts: string[] = []
  readonly #inner = new TrigramEmbedder()

  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    this.texts.push(...texts)
    return this.#inner.embed(texts, signal)
  }
}

class RecoveringEmbedder implements Embedder {
  readonly id = "recovering-trigram-256"
  calls = 0
  readonly #inner = new TrigramEmbedder()

  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    this.calls += 1
    if (this.calls <= 2) return Promise.reject(new Error("embedder is warming"))
    return this.#inner.embed(texts, signal)
  }
}

class RefusingEmbedder implements Embedder {
  readonly id = "refusing"
  calls = 0

  embed(): Promise<readonly Float32Array[]> {
    this.calls += 1
    return Promise.reject(new EmbedderFault("the request is permanently invalid", false))
  }
}

const json = async <T>(response: Response): Promise<T> => response.json() as Promise<T>

test("TEI partitions a finite embedding request without changing vector order", async () => {
  const batches: number[] = []
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { inputs: string[] }
    batches.push(body.inputs.length)
    return new Response(JSON.stringify(body.inputs.map((text) => [Number(text) + 1, 1])), { status: 200 })
  }) as typeof globalThis.fetch
  const texts = Array.from({ length: 65 }, (_, at) => String(at))
  const vectors = await new TeiEmbedder("http://embed.invalid/embed", fetcher, 32).embed(texts)
  assert.deepEqual(batches, [32, 32, 1])
  assert.equal(vectors.length, texts.length)
  assert.ok((vectors[0]?.[0] ?? Infinity) < (vectors[64]?.[0] ?? -Infinity))
})

test("semantic recall is a resumable address projection over graph closure", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-"))
  const memory = Memory.volatile()
  const machine = new Machine({ limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  machine.start()
  const world = new World(machine, { identity: "indexer-e2e" })
  const server = new BerryServer({ world })
  await server.listen(0)
  const address = server.address()
  assert.ok(address !== undefined)
  const door = `http://127.0.0.1:${address.port}`
  const embedder = new CountingEmbedder()
  let index: Awaited<ReturnType<typeof startSemanticIndex>> | undefined
  try {
    const first = world.input([{ kind: "text", text: "the winter migration passes the northern lighthouse every september" }])
    index = await startSemanticIndex({ door, directory, embedder })
    await index.caughtUp()

    const health = await json<{ machineId: string; sourceHead: string; indexedHead: string; blocks: number; chunks: number }>(await fetch(`${index.url}/health`))
    assert.equal(health.machineId, world.identity)
    assert.equal(health.sourceHead, first.value)
    assert.equal(health.indexedHead, first.value)
    assert.ok(health.blocks > 1)
    assert.ok(health.chunks > 0)

    const found = await json<{ hits: Array<{ address: string; preview: string }> }>(await fetch(`${index.url}/search?q=${encodeURIComponent("northern lighthouse migration")}`))
    assert.equal(found.hits[0]?.address, first.value)
    assert.match(found.hits[0]?.preview ?? "", /northern lighthouse/)

    const tool = new RecallTool({ url: index.url, machineId: world.identity, memory })
    const recalled = await tool.invoke({ query: "northern lighthouse migration", limit: 1 })
    assert.equal(recalled[0]?.kind, "json")
    assert.equal(recalled[1]?.kind === "block" ? recalled[1].block.equals(first) : false, true)

    const scope = readdirSync(directory)
    assert.equal(scope.length, 1)
    const covered = readFileSync(join(directory, scope[0] as string, "covered"), "utf8").trim().split("\n")
    const position = new Map(covered.map((held, at) => [held, at]))
    for (const held of covered) {
      const entry = await json<WireMemoryEntry>(await fetch(`${door}/memory?address=${encodeURIComponent(held)}`))
      if (entry.kind !== "block") continue
      for (const parent of entry.block.parents) assert.ok((position.get(parent) ?? Infinity) < (position.get(held) ?? -1), `${parent} must be covered before ${held}`)
    }

    const beforeFresh = embedder.texts.length
    const second = world.input([{ kind: "text", text: "the bronze garden gate opens only when the evening bell rings" }])
    const deadline = Date.now() + 5_000
    for (;;) {
      const state = await json<{ indexedHead?: string }>(await fetch(`${index.url}/health`))
      if (state.indexedHead === second.value) break
      assert.ok(Date.now() < deadline, "memory notification did not wake the index projection")
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const fresh = embedder.texts.slice(beforeFresh)
    assert.ok(fresh.some((text) => text.includes("bronze garden gate")))
    assert.ok(fresh.every((text) => !text.includes("winter migration")))

    await index.close()
    index = undefined
    const beforeRestart = embedder.texts.length
    const reopened = await startSemanticIndex({ door, directory, embedder })
    index = reopened
    await reopened.caughtUp()
    assert.equal(embedder.texts.length, beforeRestart, "covered closure must not be embedded again")
  } finally {
    await index?.close().catch(() => undefined)
    await server.close().catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})

test("recall refuses a sidecar that names another machine", async () => {
  const memory = Memory.volatile()
  const foreign = new RecallTool({
    url: "http://index.invalid",
    machineId: "standing-machine",
    memory,
    fetch: (async () => new Response(JSON.stringify({ machineId: "other-machine", hits: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof globalThis.fetch,
  })

  await assert.rejects(foreign.invoke({ query: "anything" }), /another machine/)
})

test("a failed projection retries under its lifetime and catches up without another memory write", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-retry-"))
  const memory = Memory.volatile()
  const machine = new Machine({ limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  machine.start()
  const world = new World(machine, { identity: "indexer-retry" })
  const head = world.input([{ kind: "text", text: "the semantic projector must recover without another graph transition" }])
  const server = new BerryServer({ world })
  await server.listen(0)
  const address = server.address()
  assert.ok(address !== undefined)
  const embedder = new RecoveringEmbedder()
  let index: Awaited<ReturnType<typeof startSemanticIndex>> | undefined
  try {
    index = await startSemanticIndex({ door: `http://127.0.0.1:${address.port}`, directory, embedder, retryMs: 10 })
    await index.caughtUp()
    const deadline = Date.now() + 2_000
    for (;;) {
      const state = await json<{ indexedHead?: string }>(await fetch(`${index.url}/health`))
      if (state.indexedHead === head.value) break
      assert.ok(Date.now() < deadline, "projection did not retry its failed dependency")
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(embedder.calls >= 3)
  } finally {
    await index?.close().catch(() => undefined)
    await server.close().catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a permanent embedding refusal is a terminal, not an unquenchable retry", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-terminal-"))
  const memory = Memory.volatile()
  const machine = new Machine({ limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), root: new VolatileRoot() })
  machine.start()
  const world = new World(machine, { identity: "indexer-terminal" })
  world.input([{ kind: "text", text: "this record is long enough to require one semantic embedding request" }])
  const server = new BerryServer({ world })
  await server.listen(0)
  const address = server.address()
  assert.ok(address !== undefined)
  const embedder = new RefusingEmbedder()
  let index: Awaited<ReturnType<typeof startSemanticIndex>> | undefined
  try {
    index = await startSemanticIndex({ door: `http://127.0.0.1:${address.port}`, directory, embedder, retryMs: 10 })
    await index.caughtUp()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(embedder.calls, 1)
    world.input([{ kind: "text", text: "another graph transition cannot repair an invalid embedder request" }])
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(embedder.calls, 1)
  } finally {
    await index?.close().catch(() => undefined)
    await server.close().catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})
