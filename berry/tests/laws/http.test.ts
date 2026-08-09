import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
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
  const http = await startHttp({ records, machine, port: 0 })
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
