import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { Memory } from "../memory/memory.ts"
import { exportBundle } from "../memory/bundle.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { FilePersistence } from "../adapters/storage/file-persistence.ts"
import { FileHead, FileStorage } from "../adapters/storage/file-storage.ts"
import { closure } from "../memory/graph.ts"

// Isolate live publication I/O: identical Machine implementation, graph and
// workload, changing only the paired persistence adapter. No provider traffic.
const machines = 4, inputs = 16, payloadBytes = 64 * 1024
const root = mkdtempSync(join(tmpdir(), "berry-publication-bench-"))
try {
  const results = []
  for (const mode of ["synchronous", "awaited"] as const) {
    const fixtures = []
    for (let i = 0; i < machines; i++) {
      const directory = join(root, mode, String(i))
      const persistence = mode === "awaited" ? new FilePersistence(directory)
        : { storage: new FileStorage(join(directory, "blocks")), heads: new FileHead(directory) }
      const memory = new Memory(persistence.storage)
      const body = memory.append(Buffer.from("publication benchmark"), [])
      const target = memory.append(contextDescriptorData({ name: "fixture", description: "fixture", parameters: { type: "object" } }, 0), [body])
      const machine = new Machine({ memory, heads: persistence.heads, resultBytes: 16000, model: () => { throw new Error("no inference in this workload") } })
      await machine.start(exportBundle(memory, target), appendValue(memory, {}))
      fixtures.push({ directory, memory, machine })
    }
    let last = performance.now(), maximumGapMs = 0
    const timer = setInterval(() => {
      const now = performance.now()
      maximumGapMs = Math.max(maximumGapMs, now - last)
      last = now
    }, 1)
    const latency: number[] = []
    await tick()
    const begin = performance.now()
    try {
      await Promise.all(fixtures.map(async ({ memory, machine }) => {
        for (let i = 0; i < inputs; i++) {
          const started = performance.now()
          const bytes = Buffer.alloc(payloadBytes, 97)
          bytes.writeUInt32LE(i)
          const address = memory.append(bytes, [])
          await machine.input([{ kind: "data", address, mediaType: "application/octet-stream" }])
          latency.push(performance.now() - started)
        }
      }))
      maximumGapMs = Math.max(maximumGapMs, performance.now() - last)
      await tick()
    } finally { clearInterval(timer) }
    const elapsedMs = performance.now() - begin
    const heads = fixtures.map(({ directory, machine }) => {
      const head = new FileHead(directory).read()!
      if (!head.equals(machine.head)) throw new Error("published head differs from disk")
      closure(new Memory(new FileStorage(join(directory, "blocks"))), head)
      return head.toString()
    })
    latency.sort((a, b) => a - b)
    results.push({ mode, elapsedMs, maximumGapMs, inputP95Ms: latency[Math.ceil(latency.length * 0.95) - 1], heads })
    for (const { machine } of fixtures) await machine.stop()
  }
  if (JSON.stringify(results[0]!.heads) !== JSON.stringify(results[1]!.heads)) throw new Error("publication adapters produced different graphs")
  console.log(JSON.stringify({ machines, inputsPerMachine: inputs, payloadBytes, results }, null, 2))
} finally { rmSync(root, { recursive: true, force: true }) }
