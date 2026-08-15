import { test } from "node:test"
import assert from "node:assert/strict"

import { sharedRead } from "../../clients/packages/protocol/shared-read.ts"

test("the glass shares one concurrent read without caching settled data", async () => {
  let starts = 0
  const read = (): Promise<string> => {
    starts += 1
    return Promise.resolve("answer")
  }
  const [left, right] = await Promise.all([sharedRead("machine:/heads", read), sharedRead("machine:/heads", read)])
  assert.equal(left, "answer")
  assert.equal(right, "answer")
  assert.equal(starts, 1, "simultaneous surfaces share one wire request")

  await sharedRead("machine:/heads", read)
  assert.equal(starts, 2, "a completed read is not cached across settlements")
})

test("different machine addresses never share a read", async () => {
  let starts = 0
  const read = async (): Promise<number> => (starts += 1)
  await Promise.all([sharedRead("machine-a:/heads", read), sharedRead("machine-b:/heads", read)])
  assert.equal(starts, 2)
})

test("a rejected shared read leaves no negative cache", async () => {
  let starts = 0
  const failing = (): Promise<string> => {
    starts += 1
    return Promise.reject(new Error("offline"))
  }
  const first = await Promise.allSettled([sharedRead("machine:/record", failing), sharedRead("machine:/record", failing)])
  assert.equal(starts, 1)
  assert.ok(first.every((result) => result.status === "rejected"))

  await assert.rejects(sharedRead("machine:/record", failing), /offline/)
  assert.equal(starts, 2)
})
