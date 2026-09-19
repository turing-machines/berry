import assert from "node:assert/strict"
import test from "node:test"
import { PreviewCache } from "../clients/app/src/preview-cache.ts"
import type { TextStorage } from "../clients/app/src/text-storage.ts"
import type { WireLinkPreview } from "../server/wire.ts"

const DAY = 24 * 60 * 60_000
const url = "https://example.org/article"
const card: WireLinkPreview = { url, title: "An article", site: "example.org", description: "Its description", image: "data:image/png;base64,iVBORw0KGgo=" }

class Storage implements TextStorage {
  value: string | null = null
  async read(): Promise<string | null> { return this.value }
  async write(value: string): Promise<void> { this.value = value }
}

test("preview cards and thumbnail bytes survive a new client without another network request", async () => {
  const storage = new Storage()
  const cache = new PreviewCache(storage, () => DAY)
  let reads = 0
  const fetch = async () => { reads++; return card }
  assert.deepEqual(await cache.read(url + "#section", fetch), card)
  const reopened = new PreviewCache(storage, () => DAY + 10)
  await reopened.ready
  assert.deepEqual(reopened.peek(url), card)
  assert.deepEqual(await reopened.read(url, fetch), card)
  assert.equal(reads, 1)
})

test("one pending preview read serves all panes; failures keep stale cards without extending freshness", async () => {
  const storage = new Storage()
  let now = DAY, reads = 0
  const cache = new PreviewCache(storage, () => now)
  await cache.read(url, async () => card)
  now += 2 * DAY
  let complete!: (value: unknown) => void
  const fetch = () => { reads++; return new Promise<unknown>(resolve => { complete = resolve }) }
  const first = cache.read(url, fetch), second = cache.read(url, fetch)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(cache.peek(url), card, "refresh does not remove a visible thumbnail")
  complete(null)
  assert.deepEqual(await first, card)
  assert.deepEqual(await second, card)
  assert.equal(reads, 1)
  const changed = { ...card, title: "Updated article" }
  assert.deepEqual(await cache.read(url, async () => changed), changed)
  now += 31 * DAY
  assert.equal(cache.peek(url), null)
  assert.equal(await cache.read(url, async () => { throw new Error("offline") }), null)
})

test("reset fences in-flight reads, restoration and already started disk writes", async () => {
  const storage = new Storage()
  let complete!: (value: unknown) => void
  const cache = new PreviewCache(storage, () => DAY)
  const pending = cache.read(url, () => new Promise(resolve => { complete = resolve }))
  await new Promise<void>(resolve => setImmediate(resolve))
  await cache.clear()
  complete(card)
  assert.equal(await pending, null)
  assert.equal(cache.peek(url), null)

  let restore!: (value: string) => void
  const starting = new PreviewCache({ read: () => new Promise(resolve => { restore = resolve }), write: value => storage.write(value) }, () => DAY)
  const clearing = starting.clear()
  restore(JSON.stringify({ version: 2, entries: [{ url, updated: DAY, preview: card }] }))
  await clearing
  assert.equal(starting.peek(url), null)

  let release!: () => void
  let writes = 0
  const slow = new PreviewCache({ read: () => storage.read(), write: async value => {
    if (++writes === 1) await new Promise<void>(resolve => { release = resolve })
    await storage.write(value)
  } }, () => DAY)
  await slow.read(url, async () => card)
  const reset = slow.clear()
  release()
  await reset
  const reopened = new PreviewCache(storage, () => DAY)
  await reopened.ready
  assert.equal(reopened.peek(url), null)
})

test("cache corruption, unavailable storage and unsafe persisted image URLs cannot break previews", async () => {
  const storage = new Storage()
  for (const value of ["{", "null", JSON.stringify({ version: 2, entries: [{ url, updated: DAY, preview: { ...card, image: "https://tracker.example/image" } }] })]) {
    storage.value = value
    const cache = new PreviewCache(storage, () => DAY)
    await cache.ready
    assert.equal(cache.peek(url), null)
    assert.deepEqual(await cache.read(url, async () => card), card)
  }
  const unavailable = new PreviewCache({ read: async () => { throw new Error("blocked") }, write: async () => { throw new Error("full") } }, () => DAY)
  assert.deepEqual(await unavailable.read(url, async () => card), card)
  await unavailable.clear()
  assert.equal(await unavailable.read("file:///private", async () => { throw new Error("must not fetch") }), null)
})

test("retention bounds both card count and thumbnail bytes, evicting least recently used cards", async () => {
  const storage = new Storage()
  const cache = new PreviewCache(storage, () => DAY)
  for (let index = 0; index < 65; index++) {
    if (index === 64) cache.peek(url + "0")
    await cache.read(url + index, async address => ({ ...card, url: address }))
  }
  assert.ok(cache.peek(url + "0"))
  assert.equal(cache.peek(url + "1"), null)
  assert.equal(JSON.parse(storage.value!).entries.length, 64)
  for (let index = 0; index < 64; index++) {
    await cache.read(url + "/large/" + index, async address => ({ ...card, url: address, image: "data:image/png;base64," + "A".repeat(340_000) }))
  }
  assert.ok(storage.value!.length <= 12 * 1024 * 1024)
  assert.equal(cache.peek(url + "0"), null)
  assert.ok(cache.peek(url + "/large/63"))
})
