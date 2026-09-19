import assert from "node:assert/strict"
import test from "node:test"
import { pageMetadata, WebLinkPreviews } from "../adapters/web/link-previews.ts"
import { publicAddress, PublicHttp } from "../adapters/web/public-http.ts"
import { previewLinks } from "../clients/app/src/markdown.ts"

test("YouTube oEmbed preserves the shared timestamp and never embeds provider HTML", async () => {
  const url = "https://www.youtube.com/watch?v=8gJYpkavusw&t=1869s"
  const calls: string[] = []
  const previews = new WebLinkPreviews({ read: async address => {
    calls.push(address.href)
    if (address.hostname === "i.ytimg.com") return { url: address.href, type: "image/png", complete: true, bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) }
    assert.equal(address.pathname, "/oembed", "the oversized watch page is not fetched")
    assert.equal(address.searchParams.get("url"), "https://www.youtube.com/watch?v=8gJYpkavusw")
    return { url: address.href, type: "application/json", complete: true, bytes: new TextEncoder().encode(JSON.stringify({ version: "1.0", title: "time stopped about three hours ago.", author_name: "Ambient Airlines", thumbnail_url: "https://i.ytimg.com/vi/8gJYpkavusw/hqdefault.jpg", html: "<script>unexpected()</script>" })) }
  } })
  const card = await previews.read(url)
  assert.equal(card?.url, url)
  assert.equal(card?.title, "time stopped about three hours ago.")
  assert.equal(card?.description, "Ambient Airlines")
  assert.match(card?.image ?? "", /^data:image\/png;base64,/)
  assert.equal(JSON.stringify(card).includes("<script>"), false)
  assert.equal(calls.length, 2)
})

test("failed oEmbed falls back to page metadata and transient failures are not retained", async () => {
  let failed = true
  const previews = new WebLinkPreviews({ read: async url => {
    if (url.pathname === "/oembed" || failed) throw new Error("temporarily unavailable")
    return { url: url.href, type: "text/html", complete: true, bytes: new TextEncoder().encode("<title>Recovered</title>") }
  } })
  const url = "https://youtu.be/8gJYpkavusw?t=1869"
  assert.equal(await previews.read(url), null)
  failed = false
  assert.equal((await previews.read(url))?.title, "Recovered")
})

test("preview extraction follows prose links, deduplicates fragments and excludes code and credentials", () => {
  assert.deepEqual(previewLinks('See https://example.org/a#one and [again](https://example.org/a#two). `https://secret.example`\n\n```\nhttps://code.example\n```\n![image](https://image.example/x.png) https://user:pass@example.org/'), ["https://example.org/a"])
  assert.equal(previewLinks("https://a.example https://b.example https://c.example https://d.example").length, 3)
  assert.deepEqual(previewLinks("https://john.doe:password@example.org/"), [])
})

test("preview metadata parses entities and preserves public hostname independently of page claims", async () => {
  assert.deepEqual(pageMetadata('<head><title>Fallback</title><meta content="Title &amp; more" property="og:title"><meta name="description" content="A description"><meta property="og:image" content="/image.png"></head><body><meta property="og:title" content="Late spoof">'), { title: "Title & more", description: "A description", image: "/image.png" })
  const calls: string[] = []
  const previews = new WebLinkPreviews({ read: async url => {
    calls.push(url.href)
    return url.pathname === "/image.png" ? { url: url.href, type: "image/png", complete: true, bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) }
      : { url: "https://redirect.example/page", type: "text/html", complete: true, bytes: new TextEncoder().encode('<meta property="og:title" content="Preview title"><meta property="og:image" content="/image.png">') }
  } })
  const [first, second] = await Promise.all([previews.read("https://example.org/page#one"), previews.read("https://example.org/page#two")])
  assert.deepEqual(first, second)
  assert.equal(first?.url, "https://example.org/page")
  assert.equal(first?.site, "example.org")
  assert.match(first?.image ?? "", /^data:image\/png;base64,/)
  assert.deepEqual(calls, ["https://example.org/page", "https://redirect.example/image.png"])
})

test("preview limits preserve titles when thumbnails fail and bound parallel work", async () => {
  const previews = new WebLinkPreviews({ read: async url => {
    if (url.pathname === "/image") throw new Error("not public")
    return { url: url.href, type: "text/html", complete: true, bytes: new TextEncoder().encode('<title>Kept</title><meta property="og:image" content="/image">') }
  } })
  assert.deepEqual(await previews.read("https://example.org/"), { url: "https://example.org/", site: "example.org", title: "Kept", description: "" })
  assert.equal(await previews.read("file:///etc/passwd"), null)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let calls = 0
  const busy = new WebLinkPreviews({ read: async url => { calls++; await gate; return { url: url.href, type: "text/plain", complete: true, bytes: new Uint8Array() } } })
  const pending = [1, 2, 3, 4, 5].map(n => busy.read(`https://example.org/${n}`))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 4) // Four pages are read at once; the fifth waits its turn and is read, never refused.
  release(); await Promise.all(pending)
  assert.equal(calls, 5)
  // A share picture of ordinary weight is carried: 300 KB was dropped under the older bound of 256 KB.
  const png = new Uint8Array(300 * 1024); png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const pictured = new WebLinkPreviews({ read: async url => url.pathname === "/image" ? { url: url.href, type: "image/png", complete: true, bytes: png }
    : { url: url.href, type: "text/html", complete: true, bytes: new TextEncoder().encode('<title>Pictured</title><meta property="og:image" content="/image">') } })
  assert.match((await pictured.read("https://example.org/"))?.image ?? "", /^data:image\/png;base64,/)
})

test("automatic previews refuse local, mapped, special-use and metadata-service addresses", async () => {
  for (const ip of ["127.0.0.1", "0.0.0.0", "10.0.0.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "169.254.169.254", "168.63.129.16", "192.0.2.1", "224.0.0.1", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fc00::1", "fe80::1", "2001:db8::1", "2002:7f00:1::1", "invalid"]) assert.equal(publicAddress(ip), false, ip)
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(publicAddress(ip), true, ip)
  const http = new PublicHttp()
  for (const url of ["http://127.1/", "http://0x7f000001/", "http://[::ffff:127.0.0.1]/", "http://localhost/", "https://example.org:8080/", "https://user:pass@example.org/"]) await assert.rejects(http.read(new URL(url), 1024, AbortSignal.timeout(1000)), /not public|not a public/)
})
