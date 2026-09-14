import assert from "node:assert/strict"
import test from "node:test"
import { ConnectionGrace } from "../utils/connection-grace.ts"

test("transport recovery cancels its deadline while repeated loss cannot postpone it", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let failures = 0
  const connection = new ConnectionGrace(() => { failures++ })
  connection.observe("disconnected")
  t.mock.timers.tick(9000)
  connection.observe("connected")
  t.mock.timers.tick(2000)
  assert.equal(failures, 0)
  connection.observe("disconnected")
  t.mock.timers.tick(9000)
  connection.observe("disconnected")
  t.mock.timers.tick(1000)
  assert.equal(failures, 1)
  connection.observe("failed")
  t.mock.timers.tick(20000)
  assert.equal(failures, 1)
})

test("terminal failure is immediate and explicit closure releases pending recovery", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let failures = 0
  const connection = new ConnectionGrace(() => { failures++ })
  connection.observe("failed")
  assert.equal(failures, 1)
  const closing = new ConnectionGrace(() => { failures++ })
  closing.observe("disconnected")
  closing.close()
  t.mock.timers.tick(20000)
  assert.equal(failures, 1)
})
