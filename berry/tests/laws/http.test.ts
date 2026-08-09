import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Llm, LlmConfig, LlmEvent } from "../../ports/llm.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { startHttp } from "../../server/http.ts"

const config: LlmConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class OnceLlm implements Llm {
  generate(): AsyncIterable<LlmEvent> {
    return (async function* () {
      yield { kind: "text", delta: "answered over http" } as LlmEvent
      yield { kind: "end", carry: null } as LlmEvent
    })()
  }
}

test("the http surface: ingress enqueues through Machine, reads serve committed records", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ records, blobs, llm: new OnceLlm(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "hello machine" }),
    })
    assert.equal(sent.status, 202)
    await machine.quiesce()

    const heads = (await (await fetch(`http://127.0.0.1:${http.port}/heads`)).json()) as JsonValue
    assert.ok(isJsonObject(heads) && Array.isArray(heads["heads"]) && isJsonObject(heads["heads"][0]))
    assert.equal(heads["heads"][0]["name"], "main")

    const record = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(record) && Array.isArray(record["record"]))
    const text = JSON.stringify(record)
    assert.ok(text.includes("hello machine")) // the landed input rides in `referenced`
    assert.ok(text.includes("answered over http"))

    const activity = (await (await fetch(`http://127.0.0.1:${http.port}/activity?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(activity) && activity["phase"] === "idle")
  } finally {
    await http.close()
  }
})

test("§10.6 byte egress: an addressed block and a descriptor's bytes under its own media type; no writes", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new Uint8Array([104, 105, 33])
  const blob = await blobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/html", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [descriptor], applyRefs: [], headChanges: [Head.create(main, descriptor.id)] })
  const machine = new Machine({ records, blobs, llm: new OnceLlm(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const served = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get("content-type"), "text/html") // §11.7: the declared type, never sniffed
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), raw)

    const block = (await (await fetch(`http://127.0.0.1:${http.port}/block?block=${descriptor.id}`)).json()) as JsonValue
    assert.ok(isJsonObject(block) && block["type"] === "blob")

    const notBlob = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${"sha256:" + "1".repeat(64)}`)
    assert.equal(notBlob.status, 404) // an unknown address is named, never guessed
  } finally {
    await http.close()
  }
})

test("§12.2 a user act lands as one user message with one JSON part — scrubbed at the door, refused when broken", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const screen = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "json", value: { spec: "a card" } }] },
    provenance: { kind: "llm", data: null },
    parents: [],
  })
  await records.commit({ blocks: [screen], applyRefs: [], headChanges: [Head.create(main, screen.id)] })
  const machine = new Machine({ records, blobs, llm: new OnceLlm(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const acted = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ screen: screen.id, event: { clicked: "approve" } }),
    })
    assert.equal(acted.status, 202)
    await machine.quiesce()
    const record = JSON.stringify(await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json())
    assert.ok(record.includes('"clicked":"approve"') || record.includes('"clicked": "approve"'))

    const unknown = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ screen: `sha256:${"2".repeat(64)}`, event: { clicked: "x" } }),
    })
    assert.equal(unknown.status, 400) // an act on an uncommitted source refuses rather than half-lands

    const oversized = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ screen: screen.id, event: { blob: "x".repeat(70 * 1024) } }),
    })
    assert.equal(oversized.status, 400)
  } finally {
    await http.close()
  }
})
