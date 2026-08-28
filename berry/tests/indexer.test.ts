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
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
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

class PartialEmbedder implements Embedder {
  readonly id = "trigram-256"
  readonly calls: number[] = []
  readonly #inner = new TrigramEmbedder()
  #failed = false

  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    return this.#inner.embed(texts, signal)
  }

  async embedBatches(texts: readonly string[], receive: (offset: number, vectors: readonly Float32Array[]) => void, signal?: AbortSignal): Promise<void> {
    this.calls.push(texts.length)
    if (!this.#failed) {
      this.#failed = true
      receive(0, await this.#inner.embed(texts.slice(0, 1), signal))
      throw new Error("projection interrupted after one admitted batch")
    }
    receive(0, await this.#inner.embed(texts, signal))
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

test("TEI defaults to the universally schedulable point cardinality", async () => {
  const batches: number[] = []
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { inputs: string[] }
    batches.push(body.inputs.length)
    return new Response(JSON.stringify(body.inputs.map(() => [1, 0])), { status: 200 })
  }) as typeof globalThis.fetch
  await new TeiEmbedder("http://embed.invalid/embed", fetcher).embed(["one", "two", "three"])
  assert.deepEqual(batches, [1, 1, 1])
})

test("TEI packs requests to the client capacity declared by the service", async () => {
  const batches: number[] = []
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (init?.method !== "POST") return new Response(JSON.stringify({ max_batch_requests: 4, max_client_batch_size: 32 }), { status: 200 })
    const body = JSON.parse(String(init.body)) as { inputs: string[] }
    batches.push(body.inputs.length)
    return new Response(JSON.stringify(body.inputs.map(() => [1, 0])), { status: 200 })
  }) as typeof globalThis.fetch
  await new TeiEmbedder("http://embed.invalid/embed", fetcher).embed(Array.from({ length: 9 }, (_, at) => String(at)))
  assert.deepEqual(batches, [4, 4, 1])
})

test("TEI retries transient capacity discovery without failing point work", async () => {
  const batches: number[] = []
  let discoveries = 0
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (init?.method !== "POST") {
      discoveries += 1
      if (discoveries === 1) throw new Error("service is warming")
      return new Response(JSON.stringify({ max_batch_requests: 3, max_client_batch_size: 3 }), { status: 200 })
    }
    const body = JSON.parse(String(init.body)) as { inputs: string[] }
    batches.push(body.inputs.length)
    return new Response(JSON.stringify(body.inputs.map(() => [1, 0])), { status: 200 })
  }) as typeof globalThis.fetch
  const embedder = new TeiEmbedder("http://embed.invalid/embed", fetcher)
  await embedder.embed(["one", "two"])
  await embedder.embed(["three", "four", "five", "six"])
  assert.equal(discoveries, 2)
  assert.deepEqual(batches, [1, 1, 3, 1])
})

test("TEI derives and remembers a schedulable batch after an explicit capacity refusal", async () => {
  const batches: number[] = []
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { inputs: string[] }
    batches.push(body.inputs.length)
    if (body.inputs.length > 2) return new Response("batch is too large", { status: 422 })
    return new Response(JSON.stringify(body.inputs.map((text) => [Number(text) + 1, 1])), { status: 200 })
  }) as typeof globalThis.fetch
  const embedder = new TeiEmbedder("http://embed.invalid/embed", fetcher, 5, 5)

  assert.equal((await embedder.embed(["0", "1", "2", "3", "4"])).length, 5)
  assert.deepEqual(batches, [5, 3, 2, 1, 2])
  batches.length = 0
  assert.equal((await embedder.embed(["5", "6", "7", "8", "9"])).length, 5)
  assert.deepEqual(batches, [2, 2, 1])
})

test("a staged semantic prefix survives interruption without claiming block coverage", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-prefix-"))
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "indexer-prefix", limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  const server = new BerryServer({ world })
  await server.listen(0)
  const address = server.address()
  assert.ok(address !== undefined)
  const door = `http://127.0.0.1:${address.port}`
  let index: Awaited<ReturnType<typeof startSemanticIndex>> | undefined
  try {
    index = await startSemanticIndex({ door, directory, embedder: new TrigramEmbedder() })
    await index.caughtUp()
    await index.close()
    index = undefined

    const head = world.input([{ kind: "text", text: "staged orchid ".repeat(250) }])
    const embedder = new PartialEmbedder()
    const lifecycle: string[] = []
    const log = { info: (message: string) => { lifecycle.push(message) }, fault: () => undefined }
    index = await startSemanticIndex({
      door,
      directory,
      embedder,
      retryMs: 10_000,
      log,
    })
    await index.caughtUp()
    let health = await json<{ indexedHead?: string; chunks: number }>(await fetch(`${index.url}/health`))
    assert.notEqual(health.indexedHead, head.value)
    const hidden = await json<{ hits: Array<{ address: string }> }>(await fetch(`${index.url}/search?q=${encodeURIComponent("staged orchid")}`))
    assert.ok(hidden.hits.every((hit) => hit.address !== head.value), "an uncommitted semantic prefix must not be searchable")
    const stagedChunks = health.chunks
    await index.close()
    index = undefined

    index = await startSemanticIndex({ door, directory, embedder, retryMs: 10_000, log })
    await index.caughtUp()
    health = await json<{ indexedHead?: string; chunks: number }>(await fetch(`${index.url}/health`))
    assert.equal(health.indexedHead, head.value)
    assert.equal(health.chunks, stagedChunks + 2)
    const visible = await json<{ hits: Array<{ address: string }> }>(await fetch(`${index.url}/search?q=${encodeURIComponent("staged orchid")}`))
    assert.equal(visible.hits[0]?.address, head.value)
    assert.deepEqual(embedder.calls, [3, 2])
    await index.close()
    index = undefined
    assert.deepEqual(lifecycle.slice(-2), ["index_closing", "index_closed"])
  } finally {
    await index?.close().catch(() => undefined)
    await server.close().catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})

test("semantic recall is a resumable address projection over graph closure", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-"))
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "indexer-e2e", limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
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
  const memory = volatileMemory()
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
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "indexer-retry", limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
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

test("memory notices cannot bypass a failed projector's retry patience", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-patience-"))
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "indexer-patience", limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  const embedder = new RecoveringEmbedder()
  let index: Awaited<ReturnType<typeof startSemanticIndex>> | undefined
  try {
    world.input([{ kind: "text", text: "the first projection attempt waits behind its declared patience wall" }])
    const server = new BerryServer({ world })
    await server.listen(0)
    const address = server.address()
    assert.ok(address !== undefined)
    try {
      index = await startSemanticIndex({ door: `http://127.0.0.1:${address.port}`, directory, embedder, retryMs: 100 })
      await index.caughtUp()
      assert.equal(embedder.calls, 1)
      world.input([{ kind: "text", text: "a new notice changes the target but cannot waive retry patience" }])
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(embedder.calls, 1)
    } finally {
      await server.close().catch(() => undefined)
    }
  } finally {
    await index?.close().catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a permanent embedding refusal is a terminal, not an unquenchable retry", { timeout: 10_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "berry-index-terminal-"))
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "indexer-terminal", limits: LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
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
