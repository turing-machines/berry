import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE, PROCESS_TYPE } from "../../core/block.ts"
import type { Bytes } from "../../core/codec.ts"
import { utf8 } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import type { HeadName, ProcessId } from "../../core/names.ts"
import type { Process, ProcessEvent, Computer, Program, ProgramHome } from "../../ports/computer.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { LineBridge } from "../../adapters/computer/line-bridge.ts"
import { Head } from "../../machine/head.ts"
import { ProcessManager, VIEW_ADDRESS_MARKER } from "../../machine/process-manager.ts"

/**
 * The live-view seam (§11.17): a process publishes one stdout JSON unit
 * `{"view": {url, title, raise?}}`; `{"view": null}` withdraws it. The
 * address is a capability — the live registry alone holds it, the
 * record keeps a marker; a refusal states itself; death disconnects.
 */

const provenance = { kind: "machine", data: null }
const main = headNameFrom("main")

class FakeProcess implements Process {
  private readonly queue: ProcessEvent[] = []
  private notify: (() => void) | undefined
  private ended = false

  emit(event: ProcessEvent): void {
    this.queue.push(event)
    this.notify?.()
  }

  writeStdin(bytes: Bytes): Promise<number> {
    return Promise.resolve(bytes.byteLength)
  }

  async closeStdin(): Promise<void> {}
  async stop(): Promise<void> {}

  events(): AsyncIterable<ProcessEvent> {
    const self = this
    return (async function* () {
      for (;;) {
        while (self.queue.length > 0) {
          const event = self.queue.shift() as ProcessEvent
          yield event
          if (event.kind === "exit") return
        }
        if (self.ended) return
        await new Promise<void>((resolve) => {
          self.notify = resolve
        })
        self.notify = undefined
      }
    })()
  }
}

class FakeComputer implements Computer {
  readonly process = new FakeProcess()

  async spawn(_id: ProcessId, _program: Program, _args: readonly string[], _signal: AbortSignal, _home: ProgramHome): Promise<Process> {
    return this.process
  }
}

const rig = async (options?: Readonly<{ reserved?: readonly string[] }>) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({ type: MESSAGE_TYPE, payload: { role: "user", parts: [{ kind: "text", text: "id" }] }, provenance, parents: [] })
  const call = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_spawn", input: {}, targets: {} },
    provenance,
    parents: [root.id],
  })
  await records.commit({ blocks: [root, call], headChanges: [Head.create(main, root.id)] })
  const changed: HeadName[] = []
  const computer = new FakeComputer()
  const manager = new ProcessManager({
    records,
    blobs,
    computer,
    bridge: () => new LineBridge(),
    graceMs: 5,
    ...(options?.reserved === undefined ? {} : { reservedViewOrigins: options.reserved }),
    viewChanged: (head) => changed.push(head),
  })
  const stdout = (text: string): void => computer.process.emit({ kind: "stdout", bytes: utf8.encode(text) })
  const until = async (condition: () => boolean | Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 200; i += 1) {
      if (await condition()) return
      await sleepMs(2)
    }
    assert.fail("condition never held")
  }
  const processPayloads = async (): Promise<readonly JsonValue[]> => {
    const at = await records.snapshot()
    const out: JsonValue[] = []
    for (const id of at.blockIds()) {
      const block = at.block(id)
      if (block !== undefined && block.type === PROCESS_TYPE) out.push(block.payload)
    }
    return out
  }
  return { records, manager, call, changed, computer, stdout, until, processPayloads }
}

const url = "http://127.0.0.1:9631/panel"

test("§11.17 an accepted declaration enters the registry; the record keeps the marker, never the address", async () => {
  const { manager, call, changed, stdout, until, processPayloads } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout(`booting\n{"view":{"url":"${url}","title":"Dev server","raise":true}}\nready\n`)
  await until(() => manager.liveViewsFor(main).length === 1)
  // the registry — and only the registry — holds the raw address
  // §12.8: the road is STATED on the live entry — a url declaration
  // is the embed road, never inferred from the address's shape.
  assert.deepEqual(manager.liveViewsFor(main), [{ process: manager.liveFor(main)[0]?.process, url, title: "Dev server", raise: true, transport: "embed" }])
  // the model-facing entry states title, raise and TRANSPORT — the
  // registry states the fact, the model never has to remember its own
  // ask — never the address
  const live = manager.liveFor(main)[0]
  assert.deepEqual(live?.view, { title: "Dev server", raise: true, transport: "embed" })
  assert.deepEqual(changed, [main])
  // the record: marker in, address out; the neighbor lines still land in order
  await until(async () => (await processPayloads()).length >= 3)
  const payloads = await processPayloads()
  const rendered = JSON.stringify(payloads)
  assert.ok(rendered.includes(VIEW_ADDRESS_MARKER), "the accepted declaration lands with the marker")
  assert.ok(!rendered.includes(url), "the raw address never becomes a block")
  assert.ok(rendered.includes("booting") && rendered.includes("ready"), "neighbor lines still land")
})

test("§11.17 a refused declaration states itself — never silence, and never the registry", async () => {
  const { manager, call, changed, stdout, until, processPayloads } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout('{"view":{"url":"https://evil.example/panel","title":"x"}}\n')
  stdout('{"view":{"url":"http://user:pw@127.0.0.1:9631/","title":"x"}}\n')
  await until(async () => (await processPayloads()).length >= 2)
  assert.equal(manager.liveViewsFor(main).length, 0)
  assert.deepEqual(changed, []) // nothing moved, nothing invalidates
  const rendered = JSON.stringify(await processPayloads())
  assert.ok(rendered.includes("view_origin_invalid"), "the reason rides the record")
  assert.ok(rendered.includes("evil.example"), "a refused address is not redacted — redaction implies the registry holds it")
})

test("§11.17 a composition-reserved origin refuses — a program never wears the machine's own pages", async () => {
  const { manager, call, stdout, until, processPayloads } = await rig({ reserved: ["http://127.0.0.1:4400"] })
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout('{"view":{"url":"http://127.0.0.1:4400/heads","title":"impostor"}}\n')
  await until(async () => (await processPayloads()).length >= 1)
  assert.equal(manager.liveViewsFor(main).length, 0)
  assert.ok(JSON.stringify(await processPayloads()).includes("view_origin_reserved"))
})

test("§12.8 an unwired road refuses stating it; the attach road's stdout ask refuses teaching its ONE entrance — the spawn", async () => {
  const { manager, call, stdout, until, processPayloads } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout('{"view":{"cast":"feedtoken-0123456789abcdef","title":"x"}}\n')
  stdout('{"view":{"attach":"drivetoken-0123456789abcdef","title":"x"}}\n')
  await until(async () => {
    const rendered = JSON.stringify(await processPayloads())
    return rendered.includes("cast_unavailable") && rendered.includes("attach_not_declarable") && rendered.includes("sys_spawn view")
  })
  // The unwired-cast refusal TEACHES: the enabling knob and the lawful
  // roads — a model that met a bare "unwired" kept its cast prior and
  // relaunched; the hint belongs in the refusal (live tape 2026-08-15).
  const rendered = JSON.stringify(await processPayloads())
  assert.ok(rendered.includes("BERRY_CAST=on"), "the refusal names the operator's enabling knob")
  assert.ok(rendered.includes("LAST RESORT"), "the refusal states cast's standing")
  assert.ok(rendered.includes("ANNOUNCEMENTS"), "the refusal points at the attach road's offer region")
  assert.equal(manager.liveViewsFor(main).length, 0)
})

test("§11.17 null withdraws; death disconnects — a dead process's URL never becomes a surface again", async () => {
  const { manager, call, changed, computer, stdout, until } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout(`{"view":{"url":"${url}","title":"panel"}}\n`)
  await until(() => manager.liveViewsFor(main).length === 1)
  stdout('{"view":null}\n')
  await until(() => manager.liveViewsFor(main).length === 0)
  assert.deepEqual(changed, [main, main]) // publish, withdraw — each one invalidation
  // republish, then die: the registry forgets the view with the process
  stdout(`{"view":{"url":"${url}","title":"panel"}}\n`)
  await until(() => manager.liveViewsFor(main).length === 1)
  computer.process.emit({ kind: "exit", code: 0, signal: null })
  await until(() => manager.liveViewsFor(main).length === 0 && manager.liveFor(main).length === 0)
  assert.equal(changed.length, 4) // publish, withdraw, publish, death
})

test("§11.17 a malformed declaration refuses with the expected shape stated", async () => {
  const { manager, call, stdout, until, processPayloads } = await rig()
  await manager.launch(main, call.id, { bytes: utf8.encode("#!server") }, [])
  stdout('{"view":{"title":"no url"}}\n')
  await until(async () => (await processPayloads()).length >= 1)
  assert.equal(manager.liveViewsFor(main).length, 0)
  const rendered = JSON.stringify(await processPayloads())
  assert.ok(rendered.includes("view_invalid"))
  assert.ok(isJsonObject((await processPayloads())[0] ?? null))
})
