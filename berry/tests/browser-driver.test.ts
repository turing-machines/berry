import assert from "node:assert/strict"
import test from "node:test"
import type { Page } from "playwright-core"
import { BrowserDriver } from "../seed/browser/driver.ts"

const fixture = () => {
  let title = "first"
  const page = {
    title: async () => title,
    goto: async (next: string) => {
      await new Promise(resolve => setTimeout(resolve, 10))
      title = next
    },
  } as unknown as Page
  const replies: Parameters<ConstructorParameters<typeof BrowserDriver>[1]>[0][] = []
  return { driver: new BrowserDriver(page, reply => replies.push(reply)), replies, title: () => title }
}

const lines = (...requests: readonly unknown[]) => Buffer.from(requests.map(request => JSON.stringify(request) + "\n").join(""))

test("the installed browser process shares one page and serializes commands across split UTF-8 input", async () => {
  const { driver, replies, title } = fixture()
  const input = lines({ id: 1, code: "await page.goto('страница'); return await page.title()" }, { id: 2, code: "return await page.title()" })
  const split = input.indexOf(Buffer.from("страница")) + 1
  await driver.read((async function* () { yield input.subarray(0, split); yield input.subarray(split) })())
  assert.deepEqual(replies, [{ id: 1, ok: true, result: "страница" }, { id: 2, ok: true, result: "страница" }])
  assert.equal(title(), "страница")
})

test("browser command failures are explicit and distinguish dispatch from validation", async () => {
  const { driver, replies, title } = fixture()
  await driver.execute(JSON.stringify({ id: 1, code: "await page.goto('changed'); throw new Error('page failed')" }))
  assert.deepEqual(replies[0], { id: 1, ok: false, error: "page failed", indeterminate: true })
  assert.equal(title(), "changed", "an error may follow a real mutation")
  await driver.execute(JSON.stringify({ id: 2, code: "await page.goto('wrong')", timeoutMs: 60001 }))
  assert.equal(title(), "changed", "validation errors cannot execute the command")
  assert.equal(replies[1]?.ok, false)
  assert.equal(replies[1]?.indeterminate, undefined)
  await driver.execute(JSON.stringify({ id: 3, code: "return await page.title()" }))
  assert.deepEqual(replies[2], { id: 3, ok: true, result: "changed" })
})

test("a browser command deadline ends the driver before queued commands dispatch", async () => {
  const { driver, replies, title } = fixture()
  const input = lines({ id: "slow", code: "await new Promise(() => {})", timeoutMs: 5 }, { id: "queued", code: "await page.goto('wrong')" })
  await driver.read((async function* () { yield input })())
  assert.equal(driver.ended, true)
  assert.equal(replies.length, 1)
  assert.equal(replies[0]?.id, "slow")
  assert.equal(replies[0]?.indeterminate, true)
  assert.match(replies[0]?.error ?? "", /exceeded 5 ms/)
  assert.match(replies[0]?.error ?? "", /stdin waitMs only waits for output/)
  assert.equal(title(), "first")
})

test("browser protocol bounds reject oversized output and incomplete input", async () => {
  const { driver, replies } = fixture()
  await driver.execute(JSON.stringify({ id: 1, code: "return 'x'.repeat(1048576)" }))
  assert.equal(replies[0]?.ok, false)
  assert.match(replies[0]?.error ?? "", /save the data to a file/)
  await assert.rejects(driver.read((async function* () { yield Buffer.alloc(1_048_577) })()), /input exceeds/)
  await assert.rejects(driver.read((async function* () { yield Buffer.from('{"id":2,"code":"return 1"}') })()), /newline/)
})
