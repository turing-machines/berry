import { test } from "node:test"
import assert from "node:assert/strict"
import { createInvalidationReader } from "../../clients/packages/protocol/invalidation.ts"

const until = async (condition: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail("condition never held")
}

test("§10.6 invalidation is a level: a settlement crossing an in-flight queue read forces a post-commit read and only that revision lands", async () => {
  const releases: ((value: string) => void)[] = []
  const demands: boolean[] = []
  const landed: string[] = []
  const reader = createInvalidationReader<Readonly<{ activity: boolean }>, string>({
    merge: (older, newer) => ({ activity: older.activity || newer.activity }),
    read: (demand) => {
      demands.push(demand.activity)
      return new Promise((resolve) => releases.push(resolve))
    },
    accept: (value) => {
      landed.push(value)
      return true
    },
    failed: () => assert.fail("the scripted read does not fail"),
  })

  reader.invalidate({ activity: true }) // queue invalidation starts the old snapshot
  await until(() => releases.length === 1)
  reader.invalidate({ activity: false }) // settlement crosses it
  releases[0]!("pre-commit")
  await until(() => releases.length === 2)
  assert.deepEqual(landed, [], "the crossed snapshot never regresses the projection")
  assert.deepEqual(demands, [true, true], "the next revision preserves the earlier activity resync demand")
  releases[1]!("settled-tip")
  await until(() => landed.length === 1)
  assert.deepEqual(landed, ["settled-tip"])
  reader.close()
})
