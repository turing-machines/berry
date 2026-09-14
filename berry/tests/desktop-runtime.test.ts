import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

test("an unconfirmed native stop has a deadline and retains the old writer until exit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const children: EventEmitter[] = []
  const kills: string[] = []
  const module = { exports: {} as { LocalRuntime: new (options: unknown) => {
    origin?: string; start(configuration: unknown): Promise<string>; stop(): Promise<void>
  } } }
  runInNewContext(readFileSync(new URL("../clients/desktop/local-runtime.cjs", import.meta.url), "utf8"), {
    module, URL, setTimeout, clearTimeout, setInterval, clearInterval,
    require: (name: string) => {
      assert.equal(name, "node:child_process")
      return { fork: () => {
        const child = Object.assign(new EventEmitter(), {
          connected: true, stderr: new EventEmitter(),
          send: (message: { kind: string }, callback: () => void) => {
            if (message.kind === "boot") queueMicrotask(() => child.emit("message", { kind: "ready", origin: "http://127.0.0.1:12345" }))
            callback()
          },
          kill: (signal: string) => { kills.push(signal); return false },
        })
        children.push(child)
        return child
      } }
    },
  })
  const runtime = new module.exports.LocalRuntime({})
  await runtime.start({})
  const stopped = runtime.stop()
  await assert.rejects(runtime.start({}), /Local runtime is stopping/)
  const refused = assert.rejects(stopped, /Could not confirm that the local runtime stopped/)
  t.mock.timers.tick(15_000)
  await refused
  assert.deepEqual(kills, ["SIGKILL"])
  assert.equal(children.length, 1)
  const retry = runtime.stop()
  children[0]!.emit("exit", 0)
  await retry
  assert.equal(runtime.origin, undefined)
  await runtime.start({})
  assert.equal(children.length, 2, "a replacement is admitted only after confirmed exit")
  const last = runtime.stop()
  children[1]!.emit("exit", 0)
  await last
})
