import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import type { RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

/**
 * The web instruments: web_search finds addresses, web_fetch reads one.
 * Everything witnessable without the live web is witnessed here — the
 * readable face of html, charitable typing, honest paging, honest
 * refusals; the engines themselves answer only on the live line.
 */

const seed = new URL("../../seed/tools/", import.meta.url).pathname

const call = (tool: string, input: unknown): Promise<Readonly<{ code: number; stdout: string; stderr: string }>> =>
  new Promise((resolve) => {
    // the key is dropped so the witnesses see the keyless branch
    const { SERPER_API_KEY: _key, ...env } = process.env
    const child = spawn(process.execPath, [join(seed, tool, "main")], { env, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (data: Buffer) => (stdout += data.toString("utf8")))
    child.stderr.on("data", (data: Buffer) => (stderr += data.toString("utf8")))
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(JSON.stringify(input))
  })

const serve = async (handler: RequestListener): Promise<Readonly<{ url: string; close: () => Promise<void> }>> => {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test("web_fetch renders html readable: junk out, entities decoded, links keep their resolved address", async () => {
  const rig = await serve((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8")
    response.end(
      `<!doctype html><html><head><title>The &amp; Guide</title><style>.x{color:JUNKRED}</style><script>var JUNKVAR=1</script></head>
<body><h1>Harbor Lights</h1><p>The bronze handle &mdash; polished &amp; true.</p>
<ul><li>first</li><li>second</li></ul>
<p><a href="/docs">Docs</a> and <a href="#top">skip</a></p></body></html>`,
    )
  })
  try {
    const answer = await call("web_fetch", { url: rig.url })
    assert.equal(answer.code, 0, answer.stderr)
    const out = JSON.parse(answer.stdout) as { url: string; type: string; title: string; content: string; total: number; next: null }
    assert.equal(out.type, "text/html")
    assert.equal(out.title, "The & Guide")
    assert.ok(out.content.includes("Harbor Lights"))
    assert.ok(out.content.includes("The bronze handle — polished & true.")) // entities decoded
    assert.ok(out.content.includes("- first")) // list items keep their shape
    assert.ok(out.content.includes(`[Docs](${rig.url}/docs)`)) // the next hop stays addressable, resolved absolute
    assert.ok(out.content.includes("skip") && !out.content.includes("#top")) // an anchor is not a hop
    assert.ok(!out.content.includes("JUNKVAR") && !out.content.includes("JUNKRED")) // script and style stay out
    assert.ok(!out.content.includes("<")) // no markup survives
    assert.equal(out.next, null)
  } finally {
    await rig.close()
  }
})

test("web_fetch passes textual answers verbatim, pages by characters, and states the final url after redirects", async () => {
  const body = '{"count":42,"word":"lantern"}'
  const rig = await serve((request, response) => {
    if (request.url === "/moved") {
      response.writeHead(302, { location: "/data" })
      response.end()
      return
    }
    response.setHeader("content-type", "application/json")
    response.end(body)
  })
  try {
    const whole = await call("web_fetch", { url: `${rig.url}/moved` })
    assert.equal(whole.code, 0, whole.stderr)
    const out = JSON.parse(whole.stdout) as { url: string; type: string; content: string; total: number; next: null }
    assert.equal(out.url, `${rig.url}/data`) // the redirect is visible in the stated final url
    assert.equal(out.type, "application/json")
    assert.equal(out.content, body) // textual answers pass through verbatim
    assert.equal(out.next, null)

    const head = await call("web_fetch", { url: `${rig.url}/data`, limit: 10 })
    const first = JSON.parse(head.stdout) as { content: string; chars: number; total: number; next: number }
    assert.equal(first.chars, 10)
    assert.equal(first.next, 10)
    assert.equal(first.total, body.length)
    const tail = await call("web_fetch", { url: `${rig.url}/data`, offset: first.next })
    const rest = JSON.parse(tail.stdout) as { content: string; next: null }
    assert.equal(first.content + rest.content, body) // paging is lossless
    assert.equal(rest.next, null)

    const past = await call("web_fetch", { url: `${rig.url}/data`, offset: 10_000 })
    assert.equal(past.code, 1)
    assert.ok(past.stderr.includes("past the end"))
  } finally {
    await rig.close()
  }
})

test("web_fetch types charitably: strict-UTF-8 bytes are text whatever the header says; true binary refuses naming the byte road", async () => {
  const rig = await serve((request, response) => {
    response.setHeader("content-type", "application/octet-stream")
    response.end(request.url === "/notes" ? "plain words of a typeless file" : Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x00, 0xfe]))
  })
  try {
    const text = await call("web_fetch", { url: `${rig.url}/notes` })
    assert.equal(text.code, 0, text.stderr)
    assert.ok((JSON.parse(text.stdout) as { content: string }).content.includes("plain words"))
    const binary = await call("web_fetch", { url: `${rig.url}/img.png` })
    assert.equal(binary.code, 1)
    assert.ok(binary.stderr.includes("binary"))
    assert.ok(binary.stderr.includes("curl") && binary.stderr.includes("pin_file")) // the road rides in the refusal
  } finally {
    await rig.close()
  }
})

test("web_fetch reads a refusing status as DATA — the site's answer rides the result; only a dead road faults", async () => {
  // The witness: npmjs.com answered 403 "Just a moment..." — a
  // complete, teaching answer — and the tool wore a red process_exit
  // as if the fetch itself had broken.
  const rig = await serve((request, response) => {
    if (request.url === "/busy") {
      response.writeHead(429, { "content-type": "text/plain", "retry-after": "7" })
      response.end("slow down")
      return
    }
    response.writeHead(404, { "content-type": "text/html" })
    response.end("<html><body><p>nothing lives here anymore</p></body></html>")
  })
  try {
    const missing = await call("web_fetch", { url: `${rig.url}/gone` })
    assert.equal(missing.code, 0, missing.stderr)
    const out = JSON.parse(missing.stdout) as { status: number; content: string }
    assert.equal(out.status, 404)
    assert.ok(out.content.includes("nothing lives here anymore")) // the body often names why
    const busy = await call("web_fetch", { url: `${rig.url}/busy` })
    assert.equal(busy.code, 0)
    const wait = JSON.parse(busy.stdout) as { status: number; retryAfter: string; content: string }
    assert.equal(wait.status, 429)
    assert.equal(wait.retryAfter, "7") // the site's own deadline rides along
  } finally {
    await rig.close()
  }
  // a port that just stopped listening — closed for real
  const { createServer: createNet } = await import("node:net")
  const freed = await new Promise<number>((resolve) => {
    const server = createNet().listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const dead = await call("web_fetch", { url: `http://127.0.0.1:${freed}/` })
  assert.equal(dead.code, 1)
  assert.ok(dead.stderr.includes("refused the connection"))
})

test("the web instruments refuse defective input before any network is touched", async () => {
  const noUrl = await call("web_fetch", {})
  assert.equal(noUrl.code, 1)
  assert.ok(noUrl.stderr.includes("url"))
  const relative = await call("web_fetch", { url: "docs/page" })
  assert.equal(relative.code, 1)
  assert.ok(relative.stderr.includes("absolute"))
  const scheme = await call("web_fetch", { url: "ftp://host/file" })
  assert.equal(scheme.code, 1)
  assert.ok(scheme.stderr.includes("http"))
  const noQuery = await call("web_search", {})
  assert.equal(noQuery.code, 1)
  assert.ok(noQuery.stderr.includes("query"))
  const blank = await call("web_search", { query: "   " })
  assert.equal(blank.code, 1)
  assert.ok(blank.stderr.includes("query"))
})
