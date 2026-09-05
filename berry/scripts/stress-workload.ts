import { decodeUtf8 } from "../utils/utf8.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { encodeJson } from "../utils/json.ts"
import assert from "node:assert/strict"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { reference } from "../processor/invocation.ts"

export const stressJobs = (memory: Memory, count: number) => {
  if (!Number.isSafeInteger(count) || count < 1 || count > 1_000) throw new Error("stress worker count must be an integer from 1 through 1000")
  return Array.from({ length: count }, (_, index) => {
    const records = Array.from({ length: 12 }, (_, row) => ({
      quantity: (index + row * 3) % 7 - 1,
      unitCents: 10 + (index * 7 + row * 11) % 90,
      state: (index + row) % 4 === 0 ? "void" : "paid",
    }))
    const task = memory.append(encodeJson({ records }), [])
    return { id: `job-${index + 1}`, task: reference(task) }
  })
}

/** Independent result oracle over the input bytes, never exposed to the model. */
export const stressExpected = (memory: Memory, jobs: readonly Readonly<{ id: string; task: string }>[]) => jobs.map(({ id, task }) => {
  assert.match(task, /^sha256:[0-9a-f]{64}$/)
  const block = memory.get(Address.parse(task.slice(7)))
  assert.ok(block !== undefined)
  const { records } = parseJson(decodeUtf8(block.data(), false)) as { records: { quantity: number; unitCents: number; state: string }[] }
  return { id, value: records.filter((record) => record.state === "paid" && record.quantity > 0).reduce((sum, record) => sum + record.quantity * record.unitCents, 0) }
})
