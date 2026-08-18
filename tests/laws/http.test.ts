import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE, passProvenance } from "../../core/block.ts"
import { decodeBundle, encodeBundle } from "../../core/bundle.ts"
import { mintTree } from "../../core/tree.ts"
import { headNameFrom } from "../../core/names.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Machine } from "../../machine/machine.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { machineStorePair, SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { renderMarkdown } from "../../adapters/markdown/render.ts"
import { projectReference } from "../../mmi/result-render.ts"
import { startHttp } from "../../server/http.ts"
import { buildRedactor } from "../../composition/redactor.ts"

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class OnceModel implements Model {
  generate(): AsyncIterable<ModelEvent> {
    return (async function* () {
      yield { kind: "text", delta: "answered over http" } as ModelEvent
      yield { kind: "end", carry: null, usage: null } as ModelEvent
    })()
  }
}

test("the http surface: ingress enqueues through Machine, reads serve committed records", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "hello machine" }),
    })
    assert.equal(sent.status, 202)
    await machine.idle()

    const heads = (await (await fetch(`http://127.0.0.1:${http.port}/heads`)).json()) as JsonValue
    assert.ok(isJsonObject(heads) && Array.isArray(heads["heads"]) && isJsonObject(heads["heads"][0]))
    assert.equal(heads["heads"][0]["name"], "main")
    // §5.13: the index door names the record line — the identity the
    // glass scopes its local memory to, stable while the store lives
    assert.equal(heads["line"], records.line)
    assert.ok(typeof heads["line"] === "string" && heads["line"] !== "")
    const again = (await (await fetch(`http://127.0.0.1:${http.port}/heads`)).json()) as JsonValue
    assert.ok(isJsonObject(again) && again["line"] === heads["line"])
    assert.notEqual(new MemoryRecords(blobs).line, records.line) // a fresh store is a fresh line

    const record = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(record) && Array.isArray(record["record"]))
    const indexed = heads["heads"][0]
    assert.ok(isJsonObject(indexed))
    assert.equal(record["tip"], indexed["tip"], "the record page names the immutable revision a settlement projection acknowledges")
    assert.equal(record["epoch"], indexed["epoch"])
    const text = JSON.stringify(record)
    assert.ok(text.includes("hello machine")) // the landed input rides in `referenced`
    assert.ok(text.includes("answered over http"))

    const activity = (await (await fetch(`http://127.0.0.1:${http.port}/activity?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(activity) && activity["phase"] === "idle")

    // §12: ONE status, one meaning — an unwired cast transport answers
    // 501 (does not exist here, terminally), never the retryable 404 a
    // not-yet-admitted feed wears: a browser adapter once polled a
    // nonexistent relay for its whole 15s deadline on a live call.
    const cast = await fetch(`http://127.0.0.1:${http.port}/cast/feed-x/events`)
    assert.equal(cast.status, 501)
    const castBody = (await cast.json()) as JsonValue
    assert.ok(isJsonObject(castBody) && isJsonObject(castBody["fault"]) && castBody["fault"]["code"] === "cast_unavailable")
  } finally {
    await http.close()
  }
})

test("§10.6 byte egress: an addressed block and a descriptor's bytes under its own media type; no writes", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new Uint8Array([104, 105, 33])
  const blob = await blobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/html", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [descriptor], headChanges: [Head.create(main, descriptor.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const served = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`)
    assert.equal(served.status, 200)
    // §11.7/§10.6: the declared type, never sniffed — and a textual type
    // leaves the door with its charset STATED (the machine's byte plane
    // is UTF-8; a bare text/* once rendered a UTF-8 prompt as mojibake).
    assert.equal(served.headers.get("content-type"), "text/html; charset=utf-8")
    assert.ok((served.headers.get("cache-control") ?? "").includes("immutable")) // the address is the content hash
    // §12.7: executable bytes wear the opaque-origin wall at EVERY door
    // that serves them — navigated directly, this html must not run on
    // the machine's origin; web reach stays (no connect-src fence:
    // containment lives at the Computer and network boundary).
    const wall = served.headers.get("content-security-policy") ?? ""
    assert.ok(wall.includes("sandbox") && !wall.includes("allow-same-origin"))
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), raw)

    // a Range request answers the slice — media surfaces seek without refetching
    const sliced = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`, { headers: { range: "bytes=1-2" } })
    assert.equal(sliced.status, 206)
    assert.equal(sliced.headers.get("content-range"), `bytes 1-2/${raw.byteLength}`)
    assert.deepEqual(new Uint8Array(await sliced.arrayBuffer()), raw.subarray(1, 3))
    // the suffix form serves the TAIL — a video player's first gesture
    // (an mp4's moov atom often sits at the end)
    const tail = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`, { headers: { range: "bytes=-2" } })
    assert.equal(tail.status, 206)
    assert.equal(tail.headers.get("content-range"), `bytes ${raw.byteLength - 2}-${raw.byteLength - 1}/${raw.byteLength}`)
    assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), raw.subarray(raw.byteLength - 2))
    const beyond = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`, { headers: { range: "bytes=99-" } })
    assert.equal(beyond.status, 416) // an unsatisfiable range is named, never clamped silently

    const block = (await (await fetch(`http://127.0.0.1:${http.port}/block?block=${descriptor.id}`)).json()) as JsonValue
    assert.ok(isJsonObject(block) && block["type"] === "blob")

    const notBlob = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${"sha256:" + "1".repeat(64)}`)
    assert.equal(notBlob.status, 404) // an unknown address is named, never guessed

    // §10.6: the one served-content-type decider — a binary type passes
    // untouched, and a descriptor that declares its own charset keeps
    // its word; the door adds the missing fact, never rewrites a stated one.
    const png = Block.create({
      type: BLOB_TYPE,
      payload: { blob: await blobs.put(new Uint8Array([1, 2, 3])), mediaType: "image/png", size: 3 },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    const worded = new TextEncoder().encode("slova v koi8")
    const declared = Block.create({
      type: BLOB_TYPE,
      payload: { blob: await blobs.put(worded), mediaType: "text/plain; charset=koi8-r", size: worded.byteLength },
      provenance: { kind: "machine", data: null },
      parents: [],
    })
    await records.commit({ blocks: [png, declared], headChanges: [] })
    const binary = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${png.id}`)
    assert.equal(binary.headers.get("content-type"), "image/png")
    // §12.7: the wall triggers on EXECUTABLE types only — verbatim bytes
    // stay unwalled, so media subresources keep working everywhere.
    assert.equal(binary.headers.get("content-security-policy"), null)
    const kept = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${declared.id}`)
    assert.equal(kept.headers.get("content-type"), "text/plain; charset=koi8-r")
  } finally {
    await http.close()
  }
})

test("§12.7 svg is an executable type: the wall rides its bytes at every door; the wall itself fences no network and never allow-same-origin", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')
  const svg = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(svgBytes), mediaType: "image/svg+xml", size: svgBytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [svg], headChanges: [Head.create(main, svg.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const served = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${svg.id}`)
    const wall = served.headers.get("content-security-policy") ?? ""
    assert.ok(wall.includes("sandbox"), "svg executes when navigated — the wall rides it")
    assert.ok(!wall.includes("allow-same-origin"))
    // §12.5: no page-only wall — the sandbox strips the ORIGIN, never
    // the network; containment lives at the Computer and network
    // boundary, one law for programs and pages.
    assert.ok(!wall.includes("connect-src") && !wall.includes("default-src"))
  } finally {
    await http.close()
  }
})

test("§10.8 the announce door: a client's statement is accepted, a malformed one refused", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "id" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const first = await fetch(`http://127.0.0.1:${http.port}/announce`, { method: "POST", body: JSON.stringify({ client: "glass", statement: "renders pages" }) })
    assert.equal(first.status, 202)
    const second = await fetch(`http://127.0.0.1:${http.port}/announce`, { method: "POST", body: JSON.stringify({ client: "glass", statement: "renders pages and cards" }) })
    assert.equal(second.status, 202)
    const broken = await fetch(`http://127.0.0.1:${http.port}/announce`, { method: "POST", body: JSON.stringify({ client: "", statement: "x" }) })
    assert.equal(broken.status, 400)
  } finally {
    await http.close()
  }
})

test("§12.2 the frame door projects html with the report prelude — /bytes stays verbatim; plain text wears the document face", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("<!DOCTYPE html>\n<html><body>a page</body></html>")
  const blob = await blobs.put(raw)
  const page = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/html", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const bareBytes = new TextEncoder().encode("<html><body>no doctype</body></html>")
  const bareBlob = await blobs.put(bareBytes)
  const bare = Block.create({
    type: BLOB_TYPE,
    payload: { blob: bareBlob, mediaType: "text/html", size: bareBytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const plainBytes = new TextEncoder().encode("not a page")
  const plainBlob = await blobs.put(plainBytes)
  const plain = Block.create({
    type: BLOB_TYPE,
    payload: { blob: plainBlob, mediaType: "text/plain", size: plainBytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [page, bare, plain], headChanges: [Head.create(main, plain.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const framed = await fetch(`http://127.0.0.1:${http.port}/page?block=${page.id}`)
    assert.equal(framed.status, 200)
    const body = await framed.text()
    // the prelude lands AFTER the doctype so standards mode holds, and
    // the page's own content rides untouched behind it
    assert.ok(body.startsWith("<!DOCTYPE html>"))
    assert.ok(body.includes("securitypolicyviolation")) // any policy refusal reports back
    // every ear stands, and the storm cap bounds the echoes at eight
    assert.ok(body.includes("page_error"))
    assert.ok(body.includes("page_resource"))
    assert.ok(body.includes("page_rejection"))
    assert.ok(body.includes("let left=8"))
    // §12.2: the appearance ear — host tokens land as --host-* custom
    // properties and a data-host-theme attribute; the page opts in
    assert.ok(body.includes("--host-"))
    assert.ok(body.includes("data-host-theme"))
    assert.ok(body.includes("a page"))
    // §12.7: the frame door pins the same opaque-origin wall — a model-
    // authored page never calls the machine's doors as the trusted glass
    const framedWall = framed.headers.get("content-security-policy") ?? ""
    assert.ok(framedWall.includes("sandbox") && !framedWall.includes("allow-same-origin"))

    // a page without a doctype takes the prelude FIRST — the ears must
    // stand before any of the page's own script can die unheard
    const bareFramed = await fetch(`http://127.0.0.1:${http.port}/page?block=${bare.id}`)
    assert.equal(bareFramed.status, 200)
    const bareBody = await bareFramed.text()
    assert.ok(bareBody.startsWith("<script>"))
    assert.ok(bareBody.endsWith("<html><body>no doctype</body></html>"))

    // /bytes answers the exact stored bytes — the projection never leaks
    const verbatim = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${page.id}`)
    assert.deepEqual(new Uint8Array(await verbatim.arrayBuffer()), raw)

    // §12.2 the face is TOTAL: plain text is a readable page, never a
    // refusal — the naming act already acked ok, and a face that
    // faults after a lawful act is the §14.5 class at the glass
    const faced = await fetch(`http://127.0.0.1:${http.port}/page?block=${plain.id}`)
    assert.equal(faced.status, 200)
    const facedBody = await faced.text()
    assert.equal((faced.headers.get("content-type") ?? "").split(";")[0], "text/html")
    assert.ok(facedBody.includes("<pre>not a page</pre>"))
    assert.ok(facedBody.includes("securitypolicyviolation")) // the prelude rides every minted face
  } finally {
    await http.close()
  }
})

test("§12.2 a user act lands as one user message with one JSON part — scrubbed at the door, refused when broken", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const source = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "json", value: { spec: "a card" } }] },
    provenance: { kind: "model", data: null },
    parents: [],
  })
  await records.commit({ blocks: [source], headChanges: [Head.create(main, source.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const acted = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ page: source.id, event: { clicked: "approve" } }),
    })
    assert.equal(acted.status, 202)
    await machine.idle()
    const record = JSON.stringify(await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json())
    assert.ok(record.includes('"clicked":"approve"') || record.includes('"clicked": "approve"'))

    // §12.6: the report DESCENDS from its source — a machine-authored
    // parent edge plus the door's own provenance mark, neither of which
    // the page controls; the stored payload stays exactly what it said.
    const at = await records.snapshot()
    const act = [...at.blockIds()]
      .map((id) => at.block(id))
      .find((b) => b !== undefined && JSON.stringify(b.payload).includes("clicked"))
    assert.ok(act !== undefined)
    assert.deepEqual([...act.parents], [source.id])
    assert.equal(act.provenance.kind, "adapter")
    assert.ok(isJsonObject(act.provenance.data) && act.provenance.data["act"] === "page")
    // §12.6: projection states the standing — derived, never stored
    const projected = projectReference((id) => at.block(id), act.id)
    assert.ok(isJsonObject(projected) && isJsonObject(projected["report"]))
    assert.equal((projected["report"] as { source?: string }).source, source.id)
    assert.ok(String((projected["report"] as { standing?: string }).standing).includes("untrusted"))

    const unknown = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ page: `sha256:${"2".repeat(64)}`, event: { clicked: "x" } }),
    })
    assert.equal(unknown.status, 400) // an act on an uncommitted source refuses rather than half-lands

    const oversized = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ page: source.id, event: { blob: "x".repeat(70 * 1024) } }),
    })
    assert.equal(oversized.status, 400)

    // §12.2: a page's death rides the same door as { page, fault } —
    // a live model rewrote one white page byte-for-byte because the
    // wall refused its CDN scripts and nothing told it.
    const died = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ page: source.id, fault: { code: "page_wall", detail: { blocked: "https://unpkg.com" } } }),
    })
    assert.equal(died.status, 202)
    await machine.idle()
    const mourned = JSON.stringify(await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json())
    assert.ok(mourned.includes("page_wall"))

    const both = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ page: source.id, event: { a: 1 }, fault: { b: 2 } }),
    })
    assert.equal(both.status, 400) // exactly one of event and fault rides an act
  } finally {
    await http.close()
  }
})

test("§11.10 GET /tree serves a manifest as one origin — html rides the prelude, assets verbatim, a missing path names the paths", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const htmlRaw = new TextEncoder().encode('<!DOCTYPE html><html><body><img src="./pic.png"></body></html>')
  const htmlDescriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(htmlRaw), mediaType: "text/html", size: htmlRaw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const pngRaw = new Uint8Array([137, 80, 78, 71])
  const pngDescriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(pngRaw), mediaType: "image/png", size: pngRaw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const manifest = mintTree([
    { path: "index.html", block: htmlDescriptor.id },
    { path: "pic.png", block: pngDescriptor.id },
  ])
  await records.commit({ blocks: [htmlDescriptor, pngDescriptor, manifest], headChanges: [Head.create(main, manifest.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    // the page loads from the manifest origin, prelude riding, so its
    // relative ./pic.png resolves against /tree/<manifest>/
    const page = await fetch(`http://127.0.0.1:${http.port}/tree/${manifest.id}/index.html`)
    assert.equal(page.status, 200)
    assert.equal((page.headers.get("content-type") ?? "").split(";")[0], "text/html")
    const body = await page.text()
    assert.ok(body.startsWith("<!DOCTYPE html>"))
    assert.ok(body.includes("securitypolicyviolation")) // the §12.2 prelude rides tree html too
    assert.ok(body.includes("./pic.png"))

    const asset = await fetch(`http://127.0.0.1:${http.port}/tree/${manifest.id}/pic.png`)
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get("content-type"), "image/png")
    assert.ok((asset.headers.get("cache-control") ?? "").includes("immutable")) // a manifest is immutable, the path's bytes never change
    assert.deepEqual(new Uint8Array(await asset.arrayBuffer()), pngRaw)

    const missing = await fetch(`http://127.0.0.1:${http.port}/tree/${manifest.id}/style.css`)
    assert.equal(missing.status, 404)
    const fault = (await missing.json()) as JsonValue
    assert.ok(JSON.stringify(fault).includes("index.html")) // the refusal names the paths that DO stand
  } finally {
    await http.close()
  }
})

test("§12.2 the frame door decides the road — a manifest redirects to its tree origin, prose wears the document face", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const htmlRaw = new TextEncoder().encode("<!DOCTYPE html><p>site</p>")
  const htmlDescriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(htmlRaw), mediaType: "text/html", size: htmlRaw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const manifest = mintTree([{ path: "index.html", block: htmlDescriptor.id }])
  const prose = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: "words, not a page" }] },
    provenance: { kind: "model", data: null },
    parents: [],
  })
  // §12.1 the immediate form: the page's own text stored as the value —
  // a live model wrote a whole dashboard into `surface/<name>` and the
  // door answered "not a page"; value and pointer are two writes into
  // one register
  const immediate = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: "<!doctype html>\n<html><body><h1>immediate dashboard</h1></body></html>" }] },
    provenance: { kind: "model", data: null },
    parents: [],
  })
  const fenced = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: '```html\n<html><body id="fenced">fenced page</body></html>\n```' }] },
    provenance: { kind: "model", data: null },
    parents: [],
  })
  await records.commit({ blocks: [htmlDescriptor, manifest, prose, immediate, fenced], headChanges: [Head.create(main, manifest.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0, markdown: renderMarkdown })
  try {
    // ONE address opens the manifest: the door redirects to the tree
    // origin so the page's relative paths resolve — no surface ever
    // re-decides this road from a guessed manifest shape.
    const redirected = await fetch(`http://127.0.0.1:${http.port}/page?block=${manifest.id}`, { redirect: "manual" })
    assert.equal(redirected.status, 302)
    assert.equal(redirected.headers.get("location"), `/tree/${encodeURIComponent(manifest.id)}/index.html`)
    const followed = await fetch(`http://127.0.0.1:${http.port}/page?block=${manifest.id}`)
    assert.equal(followed.status, 200)
    assert.ok((await followed.text()).includes("site"))
    // the immediate road: a message whose words ARE an html document
    // projects like the blob it could have been, the prelude riding
    const direct = await fetch(`http://127.0.0.1:${http.port}/page?block=${immediate.id}`)
    assert.equal(direct.status, 200)
    const directBody = await direct.text()
    assert.ok(directBody.includes("immediate dashboard"))
    assert.ok(directBody.includes("<script>")) // the §12.2 report prelude rides the projection
    // a fenced page unwraps — a model often fences what it stores
    const unfenced = await fetch(`http://127.0.0.1:${http.port}/page?block=${fenced.id}`)
    assert.equal(unfenced.status, 200)
    const unfencedBody = await unfenced.text()
    assert.ok(unfencedBody.includes("fenced page"))
    assert.ok(!unfencedBody.includes("```"))
    // the SOURCE face: the same one decider serves the page's text —
    // a Raw reader once hardwired /bytes and read a 400 off an
    // immediate page
    const blobSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${htmlDescriptor.id}&face=source`)
    assert.equal(blobSource.status, 200)
    assert.equal((blobSource.headers.get("content-type") ?? "").split(";")[0], "text/plain")
    assert.equal(await blobSource.text(), "<!DOCTYPE html><p>site</p>") // verbatim, no prelude
    const wordSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${immediate.id}&face=source`)
    assert.equal(wordSource.status, 200)
    const wordBody = await wordSource.text()
    assert.ok(wordBody.includes("immediate dashboard") && !wordBody.includes("<script>"))
    // a tree's source is its own manifest — the record it is
    const treeSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${manifest.id}&face=source`)
    assert.equal(treeSource.status, 200)
    assert.ok((await treeSource.text()).includes("index.html"))
    // §12.2 the face is TOTAL: prose words project as the rendered
    // DOCUMENT they already are — a live model named a markdown
    // report and read a 400 off its own pane
    const document = await fetch(`http://127.0.0.1:${http.port}/page?block=${prose.id}`)
    assert.equal(document.status, 200)
    assert.equal((document.headers.get("content-type") ?? "").split(";")[0], "text/html")
    const documentBody = await document.text()
    assert.ok(documentBody.includes("words, not a page"))
    assert.ok(documentBody.includes("<p>")) // rendered, not raw words in an iframe
  } finally {
    await http.close()
  }
})

test("§12.2 the face is TOTAL — markdown renders inert, native types redirect to bytes, a binary wears the artifact face, any block is its record", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  // the live victim: a markdown report named under surface/<name>
  const mdRaw = new TextEncoder().encode('# Report\n\n- one\n- two\n\n```html\n<b>code</b>\n```\n\n<script>alert(1)</script>')
  const md = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(mdRaw), mediaType: "text/markdown", size: mdRaw.byteLength },
    provenance: { kind: "machine", data: { name: "test.md" } },
    parents: [],
  })
  const pngRaw = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const png = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(pngRaw), mediaType: "image/png", size: pngRaw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const binRaw = new Uint8Array([0x7f, 0x45, 0x4c, 0x46])
  const bin = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(binRaw), mediaType: "application/octet-stream", size: binRaw.byteLength },
    provenance: { kind: "machine", data: { name: "tool.bin" } },
    parents: [],
  })
  const wordless = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "json", value: { fact: 41 } }] },
    provenance: { kind: "model", data: null },
    parents: [],
  })
  const clipRaw = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
  const clip = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(clipRaw), mediaType: "video/mp4", size: clipRaw.byteLength },
    provenance: { kind: "machine", data: { name: "cat.mp4" } },
    parents: [],
  })
  // §3.6 at the face: the LETTER — a user message carrying the video as
  // a block part, the §7.1 shape an attachment send lands as
  const letter = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "the cat drives" }, { kind: "block", block: clip.id }] },
    provenance: { kind: "adapter", data: null },
    parents: [clip.id],
  })
  await records.commit({ blocks: [md, png, bin, wordless, clip, letter], headChanges: [Head.create(main, letter.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0, markdown: renderMarkdown })
  try {
    // markdown projects as a rendered document wearing the prelude —
    // and THE DOCUMENT FACE EXECUTES NOTHING: raw html shows as text
    const doc = await fetch(`http://127.0.0.1:${http.port}/page?block=${md.id}`)
    assert.equal(doc.status, 200)
    const docBody = await doc.text()
    assert.ok(docBody.includes("<h1>Report</h1>"))
    assert.ok(docBody.includes("<li>one</li>"))
    assert.ok(docBody.includes("&lt;b&gt;code&lt;/b&gt;")) // the fence stays code
    assert.ok(!docBody.includes("<script>alert")) // raw html never executes
    assert.ok(docBody.includes("securitypolicyviolation")) // the prelude rides
    // and its source face is the markdown text itself — the Raw gesture
    const docSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${md.id}&face=source`)
    assert.equal(docSource.status, 200)
    assert.ok((await docSource.text()).startsWith("# Report"))
    // a type the substrate itself draws redirects to byte egress
    const image = await fetch(`http://127.0.0.1:${http.port}/page?block=${png.id}`, { redirect: "manual" })
    assert.equal(image.status, 302)
    assert.equal(image.headers.get("location"), `/bytes?block=${encodeURIComponent(png.id as string)}`)
    // any other bytes wear the ARTIFACT face: name, type, size, the byte road
    const artifact = await fetch(`http://127.0.0.1:${http.port}/page?block=${bin.id}`)
    assert.equal(artifact.status, 200)
    const artifactBody = await artifact.text()
    assert.ok(artifactBody.includes("application/octet-stream"))
    assert.ok(artifactBody.includes("tool.bin"))
    assert.ok(artifactBody.includes(`/bytes?block=${encodeURIComponent(bin.id as string)}`))
    // §12.2 source charity: these octet-stream bytes ARE strict UTF-8,
    // so they hold text and the reader gets it — the glass charitably
    // reads a code file uploaded typeless
    const binSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${bin.id}&face=source`)
    assert.equal(binSource.status, 200)
    assert.ok((await binSource.text()).includes("ELF"))
    // bytes that hold no text are the one lawful refusal, naming the
    // byte road (0x89 is a bare continuation byte — never UTF-8)
    const pngSource = await fetch(`http://127.0.0.1:${http.port}/page?block=${png.id}&face=source`)
    assert.equal(pngSource.status, 400)
    assert.ok((await pngSource.text()).includes("/bytes"))
    // a wordless message faces as its own record — never a refusal
    const record = await fetch(`http://127.0.0.1:${http.port}/page?block=${wordless.id}`)
    assert.equal(record.status, 200)
    const recordBody = await record.text()
    assert.ok(recordBody.includes("message"))
    assert.ok(recordBody.includes("fact"))
    // §3.6 naming the LETTER shows the ENCLOSURE: the message's words
    // render and its video attachment embeds as a playing element — a
    // live model named the attachment's message under surface/<name>
    // and the face showed the record while the model narrated a player
    const enclosed = await fetch(`http://127.0.0.1:${http.port}/page?block=${letter.id}`)
    assert.equal(enclosed.status, 200)
    const enclosedBody = await enclosed.text()
    assert.ok(enclosedBody.includes("the cat drives"))
    assert.ok(enclosedBody.includes(`<video controls playsinline src="/bytes?block=${encodeURIComponent(clip.id as string)}"`))
    // §17 Priors at the byte door: the letter addressed at /bytes
    // redirects to its ONE enclosure — a page's <video> once sourced
    // the delivery's message id and played nothing
    const unwrapped = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${letter.id}`, { redirect: "manual" })
    assert.equal(unwrapped.status, 302)
    assert.equal(unwrapped.headers.get("location"), `/bytes?block=${encodeURIComponent(clip.id as string)}`)
    const followed = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${letter.id}`)
    assert.deepEqual(new Uint8Array(await followed.arrayBuffer()), clipRaw)
    // a message with no enclosure refuses toward its face, never a bare wall
    const none = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${wordless.id}`)
    assert.equal(none.status, 400)
    assert.ok(JSON.stringify(await none.json()).includes("/page"))
  } finally {
    await http.close()
  }
})

test("§10.9 GET /processes serves the head's live registry — what the model's PROCESSES region sees, a page sees", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const page = (await (await fetch(`http://127.0.0.1:${http.port}/processes?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(page) && Array.isArray(page["processes"]))
    assert.equal((page["processes"] as readonly JsonValue[]).length, 0) // no manager composed — an honest empty registry, never a guess
    // §17 Priors: an EMPTY head parameter is the unset spelling — it
    // reads as the root head, exactly like an absent one.
    const empty = await fetch(`http://127.0.0.1:${http.port}/processes?head=`)
    assert.equal(empty.status, 200)
    assert.ok(JSON.stringify(await empty.json()).includes('"main"'))
    const unknown = await fetch(`http://127.0.0.1:${http.port}/processes?head=ghost`)
    assert.equal(unknown.status, 404)
  } finally {
    await http.close()
  }
})

test("§10.D4 ONE status decider: an unknown head answers 404 from every door it surfaces at — no door hardcodes its own status", async () => {
  // /close once answered 400 for a ghost while /interrupt answered
  // 404, and /activity served a 200 IDLE register for a head that was
  // never admitted — three doors, three truths. The decider is one.
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    // /send stands apart by its own law: the message block lands
    // BEFORE delivery, so a ghost target answers 409 separating the
    // two facts — the block committed, the delivery refused by name.
    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, { method: "POST", body: JSON.stringify({ head: "ghost", text: "x" }) })
    assert.equal(sent.status, 409, "/send: the block landed; only the delivery failed")
    const separated = (await sent.json()) as { block?: string; fault?: { code?: string } }
    assert.ok(typeof separated.block === "string" && separated.fault?.code === "head_unknown")
    const asks: readonly Readonly<{ door: string; init: RequestInit }>[] = [
      { door: "/run", init: { method: "POST", body: JSON.stringify({ head: "ghost", value: "x", input: "open", name: "workers/w" }) } },
      { door: "/model", init: { method: "POST", body: JSON.stringify({ head: "ghost", config: null }) } },
      { door: "/close", init: { method: "POST", body: JSON.stringify({ head: "ghost" }) } },
      { door: "/activity?head=ghost", init: {} },
      { door: "/usage?head=ghost", init: {} },
    ]
    for (const ask of asks) {
      const answer = await fetch(`http://127.0.0.1:${http.port}${ask.door}`, ask.init)
      assert.equal(answer.status, 404, `${ask.door}: an unknown head is 404 everywhere`)
      const body = (await answer.json()) as { fault?: { code?: string } }
      assert.equal(body.fault?.code, "head_unknown", `${ask.door}: the fault names the class`)
    }
  } finally {
    await http.close()
  }
})

test("§17 Priors: POST /closure with an EMPTY head lands only — unset never buys a surprise delivery", async () => {
  // The read doors default an unset head to root because they REQUIRE
  // one; the closure head is an optional delivery ask, so the empty
  // spelling of unset must mean the same as absence — a client that
  // templates `?head=` from a taught shape asks for nothing.
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const foreign = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "travelling block" }] },
    provenance: { kind: "adapter", data: null },
    parents: [],
  })
  const bytes = await encodeBundle(
    (id) => (id === foreign.id ? foreign : undefined),
    () => Promise.resolve(undefined),
    [foreign.id],
  )
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    // §5.6/§10.6: the ONE formerly-silent write notifies — a landed
    // closure fires the `graph` notice, so no cursor (the recall
    // indexer) ever needs a safety poll to see it.
    const noticed: string[] = []
    const unsubscribe = machine.observation.subscribe((notice) => noticed.push(notice.kind))
    const landed = await fetch(`http://127.0.0.1:${http.port}/closure?head=`, { method: "POST", body: bytes })
    assert.equal(landed.status, 200)
    const answer = (await landed.json()) as JsonValue
    assert.ok(isJsonObject(answer))
    assert.deepEqual(answer["roots"], [foreign.id])
    assert.equal(answer["delivered"], undefined) // landed, delivered nowhere
    const view = (await records.snapshot()).head(main)
    assert.ok(view !== undefined)
    assert.equal(view.tip, root.id) // the head never moved
    assert.ok(noticed.includes("graph"), "the landed closure fired the graph notice — the event model is total")
    unsubscribe()
  } finally {
    await http.close()
  }
})

test("§10.6 an /events subscriber that stops reading is severed — the queue never grows the machine", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const { connect } = await import("node:net")
    const { randomBytes } = await import("node:crypto")
    const socket = connect(http.port, "127.0.0.1")
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
    const key = randomBytes(16).toString("base64")
    socket.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    // read the 101 so the subscription provably stands, then stop
    // reading forever — the laggard subscriber, exactly
    await new Promise<void>((resolve) => socket.once("data", () => resolve()))
    socket.pause()
    // flood: a delta burst past the ws layer's backpressure cap queues
    // in process memory and trips the guard; the door drops this
    // subscriber, not the machine
    const delta = "x".repeat(16 * 1024)
    for (let i = 0; i < 3000; i += 1) machine.observation.event(main, { kind: "text", delta })
    // Surface the sever: a paused victim never observes its own cut —
    // the RST sits behind the unread flood until the socket resumes.
    socket.on("error", () => undefined)
    socket.resume()
    await closed
    // the machine stands: a fresh subscriber still hears notices
    machine.observation.settled(main, root.id)
    const activity = (await (await fetch(`http://127.0.0.1:${http.port}/activity?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(activity))
  } finally {
    await http.close()
  }
})

test("§12 the doors teaching states the true envelopes — machine.md's shapes never drift from the live answers", async () => {
  // A live page guessed the door envelopes — Object.entries over
  // /heads drew the one `heads` field as a head named "heads", and
  // nothing threw, so no fault ever landed: silent garbage. The
  // vocabulary now stands at the point of use, and this witness pins
  // every taught envelope to the doors' own answers.
  const teaching = await readFile(new URL("../../seed/prompts/machine.md", import.meta.url), "utf8")
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const taughtDoors = [
      { door: "/heads", label: "/heads", next: "/record" },
      { door: "/record?head=main", label: "/record", next: "/activity" },
      { door: "/activity?head=main", label: "/activity", next: "/processes" },
      { door: "/processes?head=main", label: "/processes", next: "/map" },
      { door: "/map?head=main", label: "/map", next: "/graph" },
      { door: "/graph", label: "/graph", next: "/events" },
    ] as const
    for (const { door, label, next } of taughtDoors) {
      const answer = (await (await fetch(`http://127.0.0.1:${http.port}${door}`)).json()) as JsonValue
      assert.ok(isJsonObject(answer))
      const start = teaching.indexOf(`- \`${label}`)
      const end = teaching.indexOf(`- \`${next}`, start + 1)
      assert.ok(start >= 0 && end > start, `the teaching has one bounded ${label} envelope`)
      const envelope = teaching.slice(start, end)
      for (const key of Object.keys(answer)) {
        assert.ok(envelope.includes(`"${key}"`), `door ${door} answers top-level "${key}" — its own taught envelope must name it`)
      }
    }
    // the entry shapes a page iterates — exactly where the live guess died
    const heads = (await (await fetch(`http://127.0.0.1:${http.port}/heads`)).json()) as JsonValue
    const entry = isJsonObject(heads) && Array.isArray(heads["heads"]) ? heads["heads"][0] : undefined
    assert.ok(isJsonObject(entry))
    for (const key of Object.keys(entry)) {
      assert.ok(teaching.includes(`"${key}"`), `a head entry carries "${key}" — the teaching must name it`)
    }
    const graph = (await (await fetch(`http://127.0.0.1:${http.port}/graph`)).json()) as JsonValue
    const graphEntry = isJsonObject(graph) && Array.isArray(graph["blocks"]) ? graph["blocks"][0] : undefined
    assert.ok(isJsonObject(graphEntry))
    for (const key of Object.keys(graphEntry)) {
      assert.ok(teaching.includes(`"${key}"`), `a graph block carries "${key}" — the teaching must name it`)
    }
    for (const kind of ["state", "delta", "settled", "fault"]) {
      assert.ok(teaching.includes(`"${kind}"`), `a notice kind "${kind}" — the teaching must name it`)
    }
  } finally {
    await http.close()
  }
})

test("§7.4 GET /record serves the queue as blocks — accepted input not yet landed renders whole, and dies with a §7.7 flush", async () => {
  // a glass once mirrored a bare `queued` count: the user's words
  // vanished on reload and the counter spun forever after a cancel
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const bytes = new Uint8Array([1, 2, 3])
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await blobs.put(bytes), mediaType: "image/png", size: bytes.byteLength },
    provenance: { kind: "user", data: { name: "pic.png" } },
    parents: [],
  })
  const sent = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "queued question" }, { kind: "block", block: descriptor.id }] },
    provenance: { kind: "user", data: null },
    parents: [descriptor.id], // §3.6: a referenced descriptor rides as a parent
  })
  await records.commit({ blocks: [root, descriptor, sent], headChanges: [Head.create(main, root.id, [sent.id])] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const page = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(page) && Array.isArray(page["queue"]))
    assert.equal(page["queued"], undefined) // the count died with the mirror — blocks are the truth
    // §11.13: the `owed` projection died with boot-healing — the queue
    // is loud by construction, so its bare length IS the debt and no
    // second count can disagree with the blocks below.
    assert.equal(page["owed"], undefined)
    const queued = page["queue"][0]
    assert.ok(isJsonObject(queued) && queued["id"] === sent.id) // the send itself, whole
    // its attachment descriptor resolves through the same referenced map
    assert.ok(isJsonObject(page["referenced"]) && isJsonObject((page["referenced"] as { [k: string]: JsonValue })[descriptor.id]))
    // the §7.7 flush: a bare interrupt empties the served queue
    await machine.interrupt(main)
    await machine.idle()
    const after = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(after) && Array.isArray(after["queue"]) && after["queue"].length === 0)
  } finally {
    await http.close()
  }
})

test("§10.6 GET /graph pages the whole record newest-first by the stable commit index", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const first = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "one" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const second = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "two" }] },
    provenance: { kind: "machine", data: null },
    parents: [first.id],
  })
  const third = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "three" }] },
    provenance: { kind: "machine", data: null },
    parents: [second.id],
  })
  await records.commit({ blocks: [first, second, third], headChanges: [Head.create(main, third.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const whole = (await (await fetch(`http://127.0.0.1:${http.port}/graph`)).json()) as JsonValue
    assert.ok(isJsonObject(whole) && whole["total"] === 3 && Array.isArray(whole["blocks"]))
    // newest first, each block wearing its stable commit index
    assert.deepEqual(
      (whole["blocks"] as JsonValue[]).map((b) => (isJsonObject(b) ? [b["id"], b["at"]] : [])),
      [
        [third.id, 2],
        [second.id, 1],
        [first.id, 0],
      ],
    )
    const envelope = (whole["blocks"] as JsonValue[])[0]
    assert.ok(isJsonObject(envelope) && Array.isArray(envelope["parents"]) && envelope["parents"][0] === second.id)

    // the cursor pages toward genesis without tearing: before=1 serves index 0 alone
    const older = (await (await fetch(`http://127.0.0.1:${http.port}/graph?before=1&limit=2`)).json()) as JsonValue
    assert.ok(isJsonObject(older) && Array.isArray(older["blocks"]))
    assert.deepEqual(
      (older["blocks"] as JsonValue[]).map((b) => (isJsonObject(b) ? b["at"] : undefined)),
      [0],
    )

    // a malformed cursor is the caller's 400, named
    const broken = await fetch(`http://127.0.0.1:${http.port}/graph?before=oops`)
    assert.equal(broken.status, 400)
    const overLimit = await fetch(`http://127.0.0.1:${http.port}/graph?limit=100000`)
    assert.equal(overLimit.status, 400)
  } finally {
    await http.close()
  }
})

test("§8.4 GET /map serves the head's folded view and core-read inline values in canonical key order", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const face = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: "the standing face" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const pair = machineStorePair(face.id, "test", { key: "surface/main", value: face.id }, { value: face.id }, { key: "surface/main", block: face.id })
  await records.commit({ blocks: [face, pair.call, pair.result], headChanges: [Head.create(main, pair.tip)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const page = (await (await fetch(`http://127.0.0.1:${http.port}/map?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(page) && Array.isArray(page["entries"]))
    const entries = page["entries"] as readonly JsonValue[]
    const named = entries.find((entry) => isJsonObject(entry) && entry["key"] === "surface/main")
    assert.ok(isJsonObject(named) && named["block"] === face.id)
    assert.equal(named["value"], "the standing face", "the door uses the core's one stored-value reading")
  } finally {
    await http.close()
  }
})

test("§10.6/§8.4 GET /standing answers a block's roles: named by keys, body of standing tools — the exporter's root-choosing fact", async () => {
  // The live class: an export gathered the BODIES (a prompt, a program)
  // and the tool contracts stayed home; nothing on the glass stated
  // that the descriptor above a body is the whole tool (§5.6).
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("print('calc')")
  const blob = await blobs.put(raw)
  const body = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/x-python", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const descriptor = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "json", value: { description: "a calculator", body: body.id } }] },
    provenance: { kind: "machine", data: null },
    parents: [body.id],
  })
  const pair = machineStorePair(
    descriptor.id,
    "test",
    { key: "tools/calc", value: descriptor.id },
    { block: descriptor.id },
    { key: "tools/calc", block: descriptor.id },
  )
  await records.commit({ blocks: [body, descriptor, pair.call, pair.result], headChanges: [Head.create(main, pair.tip)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const ofBody = (await (await fetch(`http://127.0.0.1:${http.port}/standing?block=${body.id}`)).json()) as JsonValue
    assert.ok(isJsonObject(ofBody))
    assert.deepEqual(ofBody["roles"], [{ head: "main", key: "tools/calc", role: "body", descriptor: descriptor.id }])
    const ofDescriptor = (await (await fetch(`http://127.0.0.1:${http.port}/standing?block=${descriptor.id}`)).json()) as JsonValue
    assert.ok(isJsonObject(ofDescriptor))
    assert.deepEqual(ofDescriptor["roles"], [{ head: "main", key: "tools/calc", role: "named" }])
    // a committed block nothing names stands with zero roles — a fact, not a fault
    const loose = (await (await fetch(`http://127.0.0.1:${http.port}/standing?block=${pair.call.id}`)).json()) as JsonValue
    assert.ok(isJsonObject(loose))
    assert.deepEqual(loose["roles"], [])
    const unknown = await fetch(`http://127.0.0.1:${http.port}/standing?block=${"sha256:" + "4".repeat(64)}`)
    assert.equal(unknown.status, 404)
  } finally {
    await http.close()
  }
})

test("§10.6/§5.6 byte egress: an addressed closure as its bundle bytes — the chosen root's closure, and only it", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("program bytes over the door")
  const blob = await blobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const tool = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "greet warmly" }, { kind: "block", block: descriptor.id }] },
    provenance: { kind: "machine", data: null },
    parents: [descriptor.id],
  })
  const personal = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "private note" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [descriptor, tool, personal], headChanges: [Head.create(main, personal.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const served = await fetch(`http://127.0.0.1:${http.port}/closure?root=${tool.id}`)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get("content-type"), "application/octet-stream")
    const raw2 = new Uint8Array(await served.arrayBuffer())
    const bundle = decodeBundle(raw2)
    assert.deepEqual(
      bundle.blocks.map((b) => b.id),
      [descriptor.id, tool.id], // parents first; the private block never leaves
    )
    assert.deepEqual(bundle.blobs.map((e) => e.blob), [blob])
    assert.deepEqual(bundle.blobs[0]?.bytes, raw)

    // §10.14: the export's gauge — `?measure` answers what the download
    // weighs, stated before any byte leaves, from the same plan.
    const measured = await fetch(`http://127.0.0.1:${http.port}/closure?root=${tool.id}&measure`)
    assert.equal(measured.status, 200)
    const gauge = (await measured.json()) as { roots: string[]; blocks: number; blobs: number; bytes: number }
    assert.deepEqual(gauge.roots, [tool.id])
    assert.equal(gauge.blocks, 2)
    assert.equal(gauge.blobs, 1)
    assert.equal(gauge.bytes, raw2.byteLength) // the gauge and the download cannot disagree

    const unknown = await fetch(`http://127.0.0.1:${http.port}/closure?root=${"sha256:" + "3".repeat(64)}`)
    assert.equal(unknown.status, 404) // a hole is named, never a smaller bundle

    const unknownMeasure = await fetch(`http://127.0.0.1:${http.port}/closure?root=${"sha256:" + "3".repeat(64)}&measure`)
    assert.equal(unknownMeasure.status, 404) // the gauge walks the same closure law

    const unaddressed = await fetch(`http://127.0.0.1:${http.port}/closure`)
    assert.equal(unaddressed.status, 400)
  } finally {
    await http.close()
  }
})

test("§5.6/§5.9 bundle ingress: a closure lands door to door — refused whole when broken, inert when landed", async () => {
  // door A: the sharer's machine, a tool beside private history
  const aBlobs = new MemoryBlobs()
  const aRecords = new MemoryRecords(aBlobs)
  const raw = new TextEncoder().encode("program bytes door to door")
  const blob = await aBlobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const tool = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "greet warmly" }, { kind: "block", block: descriptor.id }] },
    provenance: { kind: "machine", data: null },
    parents: [descriptor.id],
  })
  const personal = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "private note" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await aRecords.commit({ blocks: [descriptor, tool, personal], headChanges: [Head.create(main, personal.id)] })
  const machineA = new Machine({ now: () => Date.now(), records: aRecords, blobs: aBlobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const doorA = await startHttp({ records: aRecords, blobs: aBlobs, machine: machineA, port: 0 })

  // door B: another machine living its own history
  const bBlobs = new MemoryBlobs()
  const bRecords = new MemoryRecords(bBlobs)
  const rootB = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await bRecords.commit({ blocks: [rootB], headChanges: [Head.create(main, rootB.id)] })
  const before = (await bRecords.snapshot()).head(main)
  assert.ok(before !== undefined)
  const machineB = new Machine({ now: () => Date.now(), records: bRecords, blobs: bBlobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const doorB = await startHttp({ records: bRecords, blobs: bBlobs, machine: machineB, port: 0 })
  try {
    const exported = await fetch(`http://127.0.0.1:${doorA.port}/closure?root=${tool.id}`)
    assert.equal(exported.status, 200)
    const bytes = new Uint8Array(await exported.arrayBuffer())

    // a corrupted bundle refuses whole: nothing lands
    const flipped = new Uint8Array(bytes)
    flipped[7] = flipped[7]! ^ 0x01
    const refused = await fetch(`http://127.0.0.1:${doorB.port}/closure`, { method: "POST", body: flipped })
    assert.equal(refused.status, 400)
    assert.equal((await bRecords.snapshot()).block(tool.id), undefined)

    // the intact bundle lands inert
    const landed = await fetch(`http://127.0.0.1:${doorB.port}/closure`, { method: "POST", body: bytes })
    assert.equal(landed.status, 200)
    const answer = (await landed.json()) as JsonValue
    assert.ok(isJsonObject(answer))
    assert.deepEqual(answer["roots"], [tool.id]) // roots are a view the blocks themselves define
    const at = await bRecords.snapshot()
    assert.ok(at.block(tool.id) !== undefined)
    assert.equal(at.block(personal.id), undefined) // the sharer's private history never crossed
    const headB = at.head(main)
    assert.ok(headB !== undefined)
    assert.equal(headB.tip, before.tip) // no schedule, no input, no name
    assert.equal(headB.epoch, before.epoch)
    assert.deepEqual(await bBlobs.get(blob), raw)

    // landing the same closure again is not an error (§5.3)
    const again = await fetch(`http://127.0.0.1:${doorB.port}/closure`, { method: "POST", body: bytes })
    assert.equal(again.status, 200)
  } finally {
    await doorA.close()
    await doorB.close()
  }
})

test("§12/§18.1 the door refuses a foreign browser origin whole and reflects only an allowed one", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0, allowedOrigins: ["https://glass.example"] })
  try {
    const evil = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify({ text: "injected" }),
    })
    assert.equal(evil.status, 403) // reads and writes alike — refused whole
    assert.equal(evil.headers.get("access-control-allow-origin"), null)
    const read = await fetch(`http://127.0.0.1:${http.port}/record?head=main`, { headers: { origin: "https://evil.example" } })
    assert.equal(read.status, 403) // the record never leaks to a foreign page

    const local = await fetch(`http://127.0.0.1:${http.port}/heads`, { headers: { origin: "http://localhost:5173" } })
    assert.equal(local.status, 200) // any loopback origin speaks
    assert.equal(local.headers.get("access-control-allow-origin"), "http://localhost:5173")
    const granted = await fetch(`http://127.0.0.1:${http.port}/heads`, { headers: { origin: "https://glass.example" } })
    assert.equal(granted.status, 200) // and a composition-granted one
    const bare = await fetch(`http://127.0.0.1:${http.port}/heads`)
    assert.equal(bare.status, 200) // no Origin header is not a browser cross-origin context
  } finally {
    await http.close()
  }
})

test("§12.2/§18.2 external input is scrubbed at the door: a pasted secret becomes its evidence mark before the block exists", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const secret = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"
  // §12.2: the door's scrub is Machine ingress state now — the HTTP
  // surface is transport only and holds no redactor of its own.
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new OnceModel(),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    // The credential was pasted after boot and was not present in the
    // composition environment: format quarantine is the only witness.
    redact: buildRedactor({}),
  })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ text: `here is my key: ${secret}` }),
    })
    assert.equal(sent.status, 202)
    const body = (await sent.json()) as JsonValue
    assert.ok(isJsonObject(body) && typeof body["block"] === "string")
    const at = await records.snapshot()
    const landed = at.block(body["block"] as never)
    assert.ok(landed !== undefined)
    const text = JSON.stringify(landed.payload)
    assert.ok(!text.includes(secret)) // the immutable record never holds the value
    assert.ok(text.includes(`[GITHUB_TOKEN: ${secret.length} chars redacted]`)) // evidence, never absence
  } finally {
    await http.close()
  }
})

test("§3.6/§3.7 attachments: bytes land blob-first through POST /blob and a send pins them as descriptors wearing the door name", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const raw = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const uploaded = await fetch(`http://127.0.0.1:${http.port}/blob`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: raw,
    })
    assert.equal(uploaded.status, 200)
    const answer = (await uploaded.json()) as JsonValue
    assert.ok(isJsonObject(answer) && typeof answer["blob"] === "string")
    assert.equal(answer["mediaType"], "image/png")
    assert.equal(answer["size"], raw.byteLength)
    assert.equal(answer["closure"], undefined) // ordinary bytes carry no closure reading

    // idempotent by content: the same bytes answer the same address
    const again = (await (await fetch(`http://127.0.0.1:${http.port}/blob`, { method: "POST", headers: { "content-type": "image/png" }, body: raw })).json()) as JsonValue
    assert.ok(isJsonObject(again) && again["blob"] === answer["blob"])

    // a send referencing unknown bytes refuses whole — nothing enters the queue
    const unknown = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ attachments: [{ blob: `sha256:${"9".repeat(64)}`, mediaType: "image/png", size: 7 }] }),
    })
    assert.equal(unknown.status, 400)
    const refused = (await unknown.json()) as JsonValue
    assert.ok(isJsonObject(refused) && isJsonObject(refused["fault"]) && refused["fault"]["code"] === "attachment_unknown")

    // §3.7: the descriptor claims, the bytes decide
    const mismatched = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ attachments: [{ blob: answer["blob"], mediaType: "image/png", size: raw.byteLength + 1 }] }),
    })
    assert.equal(mismatched.status, 400)
    const sizeFault = (await mismatched.json()) as JsonValue
    assert.ok(isJsonObject(sizeFault) && isJsonObject(sizeFault["fault"]) && sizeFault["fault"]["code"] === "blob_size_mismatch")

    // an empty send is refused with the whole expected shape
    const empty = await fetch(`http://127.0.0.1:${http.port}/send`, { method: "POST", body: JSON.stringify({}) })
    assert.equal(empty.status, 400)

    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "look at this", attachments: [{ blob: answer["blob"], mediaType: "image/png", size: raw.byteLength, name: "shot.png" }] }),
    })
    assert.equal(sent.status, 202)
    const sentAnswer = (await sent.json()) as JsonValue
    assert.ok(isJsonObject(sentAnswer) && typeof sentAnswer["block"] === "string")
    await machine.idle()

    // the message pins the descriptor as part and parent (§4.7)
    const message = (await (await fetch(`http://127.0.0.1:${http.port}/block?block=${sentAnswer["block"]}`)).json()) as JsonValue
    assert.ok(isJsonObject(message) && isJsonObject(message["payload"]))
    const parts = message["payload"]["parts"]
    assert.ok(Array.isArray(parts) && isJsonObject(parts[0]) && isJsonObject(parts[1]))
    assert.deepEqual(parts[0], { kind: "text", text: "look at this" })
    const descriptorId = parts[1]["block"]
    assert.ok(typeof descriptorId === "string")
    assert.deepEqual(message["parents"], [descriptorId])

    // §3.7: the name the bytes wore at the door rides as descriptor provenance
    const descriptor = (await (await fetch(`http://127.0.0.1:${http.port}/block?block=${descriptorId}`)).json()) as JsonValue
    assert.ok(isJsonObject(descriptor) && descriptor["type"] === "blob")
    assert.ok(isJsonObject(descriptor["provenance"]) && isJsonObject(descriptor["provenance"]["data"]))
    assert.equal(descriptor["provenance"]["data"]["name"], "shot.png")

    // the record resolves the reference transitively: delivery → message → descriptor
    const record = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(record) && isJsonObject(record["referenced"]))
    assert.ok(isJsonObject(record["referenced"][descriptorId]))

    // byte egress keeps the name — a download wears it (§3.7)
    const served = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptorId}`)
    assert.equal(served.status, 200)
    assert.equal(served.headers.get("content-type"), "image/png")
    assert.ok((served.headers.get("content-disposition") ?? "").includes('filename="shot.png"'))
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), raw)
  } finally {
    await http.close()
  }
})

test("§5.6 a bundle attachment is closure ingress: content lands inert and the send message is the arrival evidence", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("#!/bin/sh\necho searched")
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob: await new MemoryBlobs().put(raw), mediaType: "text/plain", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const tool = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "the shared tool" }, { kind: "block", block: descriptor.id }] },
    provenance: { kind: "machine", data: null },
    parents: [descriptor.id],
  })
  const bundleBytes = await encodeBundle(
    (id) => (id === descriptor.id ? descriptor : id === tool.id ? tool : undefined),
    () => Promise.resolve(raw),
    [tool.id],
  )

  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    // the upload detects the closure reading — pure detection, nothing lands
    const uploaded = (await (
      await fetch(`http://127.0.0.1:${http.port}/blob`, { method: "POST", body: bundleBytes })
    ).json()) as JsonValue
    assert.ok(isJsonObject(uploaded) && typeof uploaded["blob"] === "string")
    assert.ok(isJsonObject(uploaded["closure"]))
    assert.equal(uploaded["closure"]["blocks"], 2)
    assert.deepEqual(uploaded["closure"]["roots"], [tool.id])
    assert.equal((await records.snapshot()).block(tool.id), undefined) // inert until the send

    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({
        text: "install this",
        attachments: [{ blob: uploaded["blob"], mediaType: "application/octet-stream", size: bundleBytes.byteLength, name: "tool.bundle" }],
      }),
    })
    assert.equal(sent.status, 202)
    const answer = (await sent.json()) as JsonValue
    assert.ok(isJsonObject(answer) && typeof answer["block"] === "string")
    await machine.idle()

    // the closure landed whole and its inner bytes are durable (§5.9)
    const at = await records.snapshot()
    assert.ok(at.block(tool.id) !== undefined)
    assert.ok(at.block(descriptor.id) !== undefined)

    // the send message is the arrival evidence — the same one shape POST /closure lands
    const message = at.block(answer["block"] as never)
    assert.ok(message !== undefined && isJsonObject(message.payload))
    const parts = message.payload["parts"]
    assert.ok(Array.isArray(parts) && isJsonObject(parts[0]) && isJsonObject(parts[1]) && isJsonObject(parts[2]))
    assert.deepEqual(parts[0], { kind: "text", text: "install this" })
    const evidence = parts[1]["value"]
    assert.ok(isJsonObject(evidence))
    assert.deepEqual(evidence["closure"], { blocks: 2, present: 0, roots: [tool.id] })
    assert.ok(String(evidence["note"]).includes("adopt content by storing its block id under your own key"))
    assert.deepEqual(parts[2], { kind: "block", block: tool.id })
    assert.deepEqual([...message.parents], [tool.id]) // the root attaches as parent (§4.7)

    // a repeat send: known blocks stay out of the commit, the evidence counts them present
    const repeat = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({
        attachments: [{ blob: uploaded["blob"], mediaType: "application/octet-stream", size: bundleBytes.byteLength }],
      }),
    })
    assert.equal(repeat.status, 202)
    const repeatAnswer = (await repeat.json()) as JsonValue
    await machine.idle()
    assert.ok(isJsonObject(repeatAnswer) && typeof repeatAnswer["block"] === "string")
    const repeated = (await records.snapshot()).block(repeatAnswer["block"] as never)
    assert.ok(repeated !== undefined && isJsonObject(repeated.payload))
    const repeatParts = repeated.payload["parts"]
    assert.ok(Array.isArray(repeatParts) && isJsonObject(repeatParts[0]))
    const repeatEvidence = repeatParts[0]["value"]
    assert.ok(isJsonObject(repeatEvidence))
    assert.deepEqual(repeatEvidence["closure"], { blocks: 2, present: 2, roots: [tool.id] })
  } finally {
    await http.close()
  }
})

test("a malformed head name answers 400 with the grammar's own fault, never a 500", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const bad = await fetch(`http://127.0.0.1:${http.port}/record?head=not%20a%20name%21`)
    assert.equal(bad.status, 400)
    const body = (await bad.json()) as JsonValue
    assert.ok(isJsonObject(body) && isJsonObject(body["fault"]) && body["fault"]["code"] === "head_name_invalid")
  } finally {
    await http.close()
  }
})

test("§5.6 the arrival evidence lists adoptable wiring the head does not hold: fold, standing-identical drop, window/after never", async () => {
  // the live tapes: a machine taught adoption in the abstract still
  // reran its standing create ritual (the wiring must cost one read),
  // and a re-imported twin of the local seed then listed five standing
  // tools plus a foreign window boundary — no-op invitations and a gun
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("#!/bin/sh\necho searched")
  // §5.9: the destination commits the descriptor pre-import, so its
  // bytes are durable in the live store; the bundle carries them anyway
  const blob = await blobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  // the door's minted shape (§14.1): one json part, the body as parent
  const contentMessage = (value: JsonValue): Block =>
    Block.create({
      type: MESSAGE_TYPE,
      payload: { role: "assistant", parts: [{ kind: "json", value }] },
      provenance: { kind: "machine", data: null },
      parents: [descriptor.id],
    })
  const echoDescriptor = contentMessage({
    description: "echo",
    input: { type: "object", properties: {}, additionalProperties: false },
    body: descriptor.id as string,
  })
  const searcherDescriptor = contentMessage({
    description: "web search",
    input: { type: "object", properties: { q: { type: "string", description: "query" } }, required: ["q"], additionalProperties: false },
    body: descriptor.id as string,
  })
  const goneDescriptor = contentMessage({
    description: "temporary",
    input: { type: "object", properties: {}, additionalProperties: false },
    body: descriptor.id as string,
  })

  // the source trajectory: a divergent twin — tools/echo re-records the
  // SAME wiring the destination holds; content addressing gives the
  // twin the same DESCRIPTOR block id, only the record blocks differ
  const base = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "a session that built a tool" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const echo = machineStorePair(
    base.id,
    "test",
    { key: "tools/echo", value: echoDescriptor.id },
    { block: echoDescriptor.id },
    { key: "tools/echo", block: echoDescriptor.id },
  )
  const searcher = machineStorePair(
    echo.tip,
    "test",
    { key: "tools/searcher", value: searcherDescriptor.id },
    { block: searcherDescriptor.id },
    { key: "tools/searcher", block: searcherDescriptor.id },
  )
  const gone = machineStorePair(
    searcher.tip,
    "test",
    { key: "tools/gone", value: goneDescriptor.id },
    { block: goneDescriptor.id },
    { key: "tools/gone", block: goneDescriptor.id },
  )
  const cleared = machineStorePair(gone.tip, "test", { key: "tools/gone", value: null }, {}, { key: "tools/gone", block: null })
  const boundary = machineStorePair(
    cleared.tip,
    "test",
    { key: "window/after", value: base.id },
    { block: base.id },
    { key: "window/after", block: base.id },
  )
  const closure = [
    descriptor,
    base,
    echoDescriptor,
    searcherDescriptor,
    goneDescriptor,
    echo.call,
    echo.result,
    searcher.call,
    searcher.result,
    gone.call,
    gone.result,
    cleared.call,
    cleared.result,
    boundary.call,
    boundary.result,
  ]
  const bytes = await encodeBundle(
    (id) => closure.find((block) => block.id === id),
    (id) => Promise.resolve(id === blob ? raw : undefined),
    [boundary.result.id],
  )

  // the destination: tools/echo already stands with identical wiring,
  // recorded on its own trajectory (different record blocks)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  const local = machineStorePair(
    root.id,
    "seed",
    { key: "tools/echo", value: echoDescriptor.id },
    { block: echoDescriptor.id },
    { key: "tools/echo", block: echoDescriptor.id },
  )
  await records.commit({
    blocks: [root, descriptor, echoDescriptor, local.call, local.result],
    headChanges: [Head.create(main, local.tip)],
  })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const delivered = await fetch(`http://127.0.0.1:${http.port}/closure?head=main`, { method: "POST", body: bytes })
    assert.equal(delivered.status, 200)
    const answer = (await delivered.json()) as JsonValue
    assert.ok(isJsonObject(answer) && isJsonObject(answer["delivered"]))
    await machine.idle()

    const at = await records.snapshot()
    const notice = at.block(answer["delivered"]["block"] as never)
    assert.ok(notice !== undefined && isJsonObject(notice.payload) && Array.isArray(notice.payload["parts"]))
    const parts = notice.payload["parts"]
    assert.ok(isJsonObject(parts[0]))
    const evidence = parts[0]["value"]
    assert.ok(isJsonObject(evidence))
    assert.deepEqual(evidence["closure"], { blocks: 15, present: 2, roots: [boundary.result.id] })
    // exactly one entry survives: tools/gone folded away by its own
    // null, tools/echo dropped as standing-identical wiring (the record
    // blocks differ, but wiring identity IS block identity — the twin's
    // descriptor block collapses to the same id), window/after never
    // enters the listing; the entry states the BLOCK the source wiring
    // named — a key inside an imported record does not travel, and
    // handed only the name a live machine rewrote a program whose blob
    // sat addressable in the store
    assert.deepEqual(evidence["store"], [{ key: "tools/searcher", block: searcherDescriptor.id, record: searcher.result.id }])
    // the listing is evidence beside an adoption teaching, never an act
    assert.ok(String(evidence["note"]).includes("trajectory-local"))
    assert.ok(String(evidence["note"]).includes("sys_store(key"))
    assert.ok(String(evidence["note"]).includes("block id"))
    const view = at.head(main)
    assert.ok(view !== undefined) // and no entry took effect: the head never ran a store

    // a repeat import brings nothing fresh — the listing names what THIS
    // arrival brought, so the evidence carries no entries at all
    const again = await fetch(`http://127.0.0.1:${http.port}/closure?head=main`, { method: "POST", body: bytes })
    assert.equal(again.status, 200)
    const answer2 = (await again.json()) as JsonValue
    assert.ok(isJsonObject(answer2) && isJsonObject(answer2["delivered"]))
    await machine.idle()
    const repeat = (await records.snapshot()).block(answer2["delivered"]["block"] as never)
    assert.ok(repeat !== undefined && isJsonObject(repeat.payload) && Array.isArray(repeat.payload["parts"]))
    assert.ok(isJsonObject(repeat.payload["parts"][0]))
    const repeatEvidence = repeat.payload["parts"][0]["value"]
    assert.ok(isJsonObject(repeatEvidence))
    assert.deepEqual(repeatEvidence["closure"], { blocks: 15, present: 15, roots: [boundary.result.id] })
    assert.equal(repeatEvidence["store"], undefined)
  } finally {
    await http.close()
  }
})

test("§10.6 the event WIRE: notices arrive as JSON frames only on change, a plain GET teaches the upgrade, and close() never waits on a subscriber", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  let wire: WebSocket | undefined
  try {
    // The dead road teaches the living one.
    const plain = await fetch(`http://127.0.0.1:${http.port}/events`)
    assert.equal(plain.status, 426)
    assert.match(JSON.stringify(await plain.json()), /WebSocket/)

    wire = new WebSocket(`ws://127.0.0.1:${http.port}/events`)
    const frames: string[] = []
    wire.addEventListener("message", (event) => frames.push(String(event.data)))
    await new Promise<void>((resolve, reject) => {
      wire?.addEventListener("open", () => resolve())
      wire?.addEventListener("error", () => reject(new Error("events wire refused")))
    })
    machine.observation.settled(main, root.id)
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && !frames.some((frame) => frame.includes('"settled"'))) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(frames.some((frame) => frame.includes('"settled"')), `the notice never crossed the wire: ${frames.join(" | ")}`)

    // The door-side kind filter: a subscriber naming its kinds never
    // even RECEIVES the rest — the wire thins at the source (a
    // streaming pass's delta torrent once woke every subscriber into
    // a read per second).
    const narrow = new WebSocket(`ws://127.0.0.1:${http.port}/events?kinds=processes`)
    const narrowFrames: string[] = []
    narrow.addEventListener("message", (event) => narrowFrames.push(String(event.data)))
    await new Promise<void>((resolve, reject) => {
      narrow.addEventListener("open", () => resolve())
      narrow.addEventListener("error", () => reject(new Error("filtered wire refused")))
    })
    machine.observation.settled(main, root.id)
    machine.observation.processesChanged(main)
    const filterDeadline = Date.now() + 3000
    while (Date.now() < filterDeadline && !narrowFrames.some((frame) => frame.includes('"processes"'))) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(narrowFrames.some((frame) => frame.includes('"processes"')), "the asked kind crossed")
    assert.ok(!narrowFrames.some((frame) => frame.includes('"settled"')), "an unasked kind never left the door")
    narrow.close()

    // §18.3: shutdown never waits on the observation wire.
    let timer: ReturnType<typeof setTimeout> | undefined
    const hung = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("hung"), 2000)
    })
    const settled = await Promise.race([http.close().then(() => "closed"), hung])
    clearTimeout(timer)
    assert.equal(settled, "closed") // a hang here is the SIGKILL that tears the log
  } finally {
    wire?.close()
    await http.close().catch(() => undefined)
  }
})

test("§3.7 a non-Latin-1 attachment name serves as RFC 5987 filename* beside an ASCII fallback — the blob stays servable", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new Uint8Array([1, 2, 3])
  const blob = await blobs.put(raw)
  const name = "レポート.pdf" // a name no Latin-1 header can carry
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "application/pdf", size: raw.byteLength },
    provenance: { kind: "adapter", data: { via: "http", name } },
    parents: [],
  })
  await records.commit({ blocks: [descriptor], headChanges: [Head.create(main, descriptor.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const served = await fetch(`http://127.0.0.1:${http.port}/bytes?block=${descriptor.id}`)
    assert.equal(served.status, 200) // the name is immutable provenance — a throwing header would brick the blob forever
    const disposition = served.headers.get("content-disposition") ?? ""
    assert.ok(disposition.includes("filename*=UTF-8''%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.pdf"))
    assert.ok(disposition.includes('filename="____.pdf"')) // ASCII-only fallback, non-ASCII replaced
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), raw)
  } finally {
    await http.close()
  }
})

test("§12.2 the caller's defect answers its own status: malformed JSON 400, an oversized body 413 naming the cap, an unknown head 404", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    // truncated JSON is the caller's defect — never a thrown 500
    const malformed = await fetch(`http://127.0.0.1:${http.port}/send`, { method: "POST", body: '{"text": "hel' })
    assert.equal(malformed.status, 400)
    const parseFault = (await malformed.json()) as JsonValue
    assert.ok(isJsonObject(parseFault) && isJsonObject(parseFault["fault"]) && parseFault["fault"]["code"] === "body_invalid")

    // a JSON door buffers under a stated cap — an uncapped body is an OOM lever
    const oversized = await fetch(`http://127.0.0.1:${http.port}/send`, {
      method: "POST",
      body: JSON.stringify({ text: "x".repeat(1100 * 1024) }),
    })
    assert.equal(oversized.status, 413)
    const capFault = (await oversized.json()) as JsonValue
    assert.ok(isJsonObject(capFault) && isJsonObject(capFault["fault"]) && capFault["fault"]["code"] === "body_too_large")
    assert.ok(isJsonObject(capFault["fault"]["detail"]) && capFault["fault"]["detail"]["cap"] === 1024 * 1024) // the refusal names the cap

    // an interrupt on an unknown head is the caller's defect too
    const ghost = await fetch(`http://127.0.0.1:${http.port}/interrupt`, { method: "POST", body: JSON.stringify({ head: "ghost" }) })
    assert.equal(ghost.status, 404)
    const headFault = (await ghost.json()) as JsonValue
    assert.ok(isJsonObject(headFault) && isJsonObject(headFault["fault"]) && headFault["fault"]["code"] === "head_unknown")
  } finally {
    await http.close()
  }
})

test("§5.6/§7.1 closure ingress with a delivery target: the arrival lands as evidence, the content stays inert", async () => {
  // the live tape: a bundle landed, the roots went to the HTTP caller
  // alone, and the machine listed its tools unaware a closure existed —
  // delivery metadata is its own block (§7.1), enqueued on request
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const raw = new TextEncoder().encode("#!/bin/sh\necho searched")
  const blob = await blobs.put(raw)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: raw.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  const tool = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "the shared tool" }, { kind: "block", block: descriptor.id }] },
    provenance: { kind: "machine", data: null },
    parents: [descriptor.id],
  })
  const bytes = await encodeBundle(
    (id) => (id === descriptor.id ? descriptor : id === tool.id ? tool : undefined),
    (id) => Promise.resolve(id === blob ? raw : undefined),
    [tool.id],
  )

  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const delivered = await fetch(`http://127.0.0.1:${http.port}/closure?head=main`, { method: "POST", body: bytes })
    assert.equal(delivered.status, 200)
    const answer = (await delivered.json()) as JsonValue
    assert.ok(isJsonObject(answer))
    assert.deepEqual(answer["roots"], [tool.id])
    assert.ok(isJsonObject(answer["delivered"]) && answer["delivered"]["head"] === "main")
    const noticeId = answer["delivered"]["block"]
    assert.ok(typeof noticeId === "string")
    await machine.idle()

    const at = await records.snapshot()
    const notice = at.block(noticeId as never)
    assert.ok(notice !== undefined)
    assert.ok(isJsonObject(notice.payload) && notice.payload["role"] === "user")
    const parts = notice.payload["parts"]
    assert.ok(Array.isArray(parts) && isJsonObject(parts[0]) && isJsonObject(parts[1]))
    const evidence = parts[0]["value"]
    assert.ok(isJsonObject(evidence))
    // counts are evidence, not decoration — one structured shape every door lands
    assert.deepEqual(evidence["closure"], { blocks: 2, present: 0, roots: [tool.id] })
    // §7.1: the notice teaches adoption, not only inertness — told just
    // "no entry", a live machine rebuilt from scratch a tool whose
    // working implementation sat addressable inside the closure
    assert.ok(String(evidence["note"]).includes("adopt content by storing its block id under your own key"))
    assert.ok(String(evidence["note"]).includes("never by rebuilding"))
    assert.deepEqual(parts[1], { kind: "block", block: tool.id }) // the roots ride as parts — projection gives them previews
    assert.deepEqual([...notice.parents], [tool.id]) // graph linkage: the notice reaches its closure

    // the head answered the delivery — arrival is on the trajectory now
    const head = at.head(main)
    assert.ok(head !== undefined)
    assert.notEqual(head.tip, root.id)

    // the content itself stayed inert: no entry moved
    assert.ok(at.block(tool.id) !== undefined)

    // a repeat import: known blocks stay out of the commit, a fresh notice still delivers
    const again = await fetch(`http://127.0.0.1:${http.port}/closure?head=main`, { method: "POST", body: bytes })
    assert.equal(again.status, 200)
    const answer2 = (await again.json()) as JsonValue
    assert.ok(isJsonObject(answer2) && isJsonObject(answer2["delivered"]))
    await machine.idle()

    // an unknown delivery target: the closure lands, the delivery refuses — two facts, separated
    const ghost = await fetch(`http://127.0.0.1:${http.port}/closure?head=ghost`, { method: "POST", body: bytes })
    assert.equal(ghost.status, 409)
    const refused = (await ghost.json()) as JsonValue
    assert.ok(isJsonObject(refused))
    assert.deepEqual(refused["roots"], [tool.id])
    assert.ok(isJsonObject(refused["fault"]))
  } finally {
    await http.close()
  }
})

class ScriptModel implements Model {
  private readonly passes: (readonly ModelEvent[])[]
  constructor(passes: readonly (readonly ModelEvent[])[]) {
    this.passes = [...passes]
  }
  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

test("§9.4 GET /record serves the head's VISIBLE trajectory: a spawned head never shows its caller's past, and neither leaks into the other", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "caller identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const model = new ScriptModel([
    // main's pass: start the child head, its standing prompt the root block
    [
      { kind: "call", index: 0, tool: "sys_run", inputDelta: JSON.stringify({ value: root.id, name: "child" }), tokens: 0 },
      { kind: "end", carry: null, usage: null },
    ],
    // main reads its settled results and rests
    [
      { kind: "text", delta: "worker started" },
      { kind: "end", carry: null, usage: null },
    ],
    // the child's own pass once its first input lands
    [
      { kind: "text", delta: "child speaks" },
      { kind: "end", carry: null, usage: null },
    ],
  ])
  const machine = new Machine({ now: () => Date.now(), records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const sent = await fetch(`http://127.0.0.1:${http.port}/send`, { method: "POST", body: JSON.stringify({ text: "spawn the worker" }) })
    assert.equal(sent.status, 202)
    await machine.idle()

    // the child's page holds none of the caller's history (§9.4: the
    // branch boundary is the page's edge, exactly as composition sees it)
    const childPage = JSON.stringify(await (await fetch(`http://127.0.0.1:${http.port}/record?head=child`)).json())
    assert.ok(!childPage.includes("caller identity"), "the caller's seed leaked into the child's page")
    assert.ok(!childPage.includes("spawn the worker"), "the caller's input leaked into the child's page")

    // the child answers its own input on its own page
    const toChild = await fetch(`http://127.0.0.1:${http.port}/send`, { method: "POST", body: JSON.stringify({ head: "child", text: "hello child" }) })
    assert.equal(toChild.status, 202)
    await machine.idle()
    const childAfter = JSON.stringify(await (await fetch(`http://127.0.0.1:${http.port}/record?head=child`)).json())
    assert.ok(childAfter.includes("child speaks"))
    assert.ok(!childAfter.includes("spawn the worker"))

    // and nothing of the child's rides the caller's WINDOW — the
    // child's close delivers its last word into main's QUEUE (§7.1:
    // that is the delivery working, input rather than history), but
    // the visible trajectory shows none of it
    const mainPage = (await (await fetch(`http://127.0.0.1:${http.port}/record?head=main`)).json()) as { record: JsonValue; queue: JsonValue }
    assert.ok(JSON.stringify(mainPage).includes("spawn the worker"))
    assert.ok(!JSON.stringify(mainPage.record).includes("child speaks"), "the child's pass leaked into the caller's window")
    assert.ok(JSON.stringify(mainPage.queue).includes("closed")) // the close notice waits as main's own accepted input
  } finally {
    await http.close()
  }
})

test("§10.20/§10.10 GET /usage: the record's and the head's folds beside the meter reading; unmetered serves null", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  const stamped = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: "billed words" }] },
    provenance: passProvenance({ provider: "openai", model: "gpt-5" }, { input: 11, output: 4, reasoning: null }),
    parents: [root.id],
  })
  await records.commit({ blocks: [root, stamped], headChanges: [Head.create(main, stamped.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const meter = { record: () => {}, reading: () => ({ spent: 15, budget: 1000, unit: "tokens" }) }
  const http = await startHttp({ records, blobs, machine, meter, port: 0 })
  try {
    const usage = (await (await fetch(`http://127.0.0.1:${http.port}/usage`)).json()) as JsonValue
    assert.ok(isJsonObject(usage))
    assert.equal(usage["line"], records.line)
    assert.deepEqual(usage["meter"], { spent: 15, budget: 1000, unit: "tokens" })
    const record = usage["record"]
    assert.ok(isJsonObject(record))
    assert.equal(record["passes"], 1)
    assert.equal(record["input"], 11)
    const head = usage["head"]
    assert.ok(isJsonObject(head) && head["name"] === "main")
    assert.ok(isJsonObject(head["usage"]) && head["usage"]["output"] === 4)
    const missing = await fetch(`http://127.0.0.1:${http.port}/usage?head=nobody`)
    assert.equal(missing.status, 404)
  } finally {
    await http.close()
  }
})

test("§10.D3 the surface listener binds loopback only — a LAN address refuses the connection outright", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const { networkInterfaces } = await import("node:os")
    const lan = Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find((entry) => entry.family === "IPv4" && !entry.internal)
    if (lan === undefined) return // no non-loopback interface on this host — nothing to probe
    // bound to 127.0.0.1, the same port on the LAN address must refuse;
    // a 0.0.0.0 bind would accept here and every test still dialing
    // 127.0.0.1 would stay green — this is the one probe that notices.
    await assert.rejects(fetch(`http://${lan.address}:${http.port}/heads`, { signal: AbortSignal.timeout(2000) }))
  } finally {
    await http.close()
  }
})

test("docs/LIVE.md: GET /processes carries the head's stream door — the ONE place the client token's path serves, absolutized, facts verbatim", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const { StreamRegister } = await import("../../machine/display/stream.ts")
  const streams = new StreamRegister({ mint: () => "door-witness-token" })
  const http = await startHttp({ records, blobs, machine, streams, port: 0 })
  try {
    // Absent a session, the page carries no stream — absence is honest.
    const bare = (await (await fetch(`http://127.0.0.1:${http.port}/processes?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(bare) && bare["stream"] === undefined)
    // Provisioned: the path serves absolutized with the register's facts.
    streams.provision(main, "main")
    const page = (await (await fetch(`http://127.0.0.1:${http.port}/processes?head=main`)).json()) as JsonValue
    assert.ok(isJsonObject(page) && isJsonObject(page["stream"]))
    const stream = page["stream"] as { url?: string; label?: string; connected?: boolean }
    assert.ok(String(stream.url).includes("/stream/door-witness-token"), "the url is the door's own path, absolutized")
    assert.equal(stream.label, "main")
    assert.equal(stream.connected, false, "the facts are the register's snapshot, never a claim")
  } finally {
    await http.close()
  }
})

test("docs/LIVE.md: POST /run births a head deterministically at the door, and GET /heads states the admitted streaming model", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: new OnceModel(),
    config,
    providers: ["fake", "live"],
    liveModel: { provider: "live", model: "scripted-live" },
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const heads = (await (await fetch(`http://127.0.0.1:${http.port}/heads`)).json()) as JsonValue
    assert.ok(isJsonObject(heads) && isJsonObject(heads["live"]) && (heads["live"] as { model?: string }).model === "scripted-live", "the dial never guesses the model")
    const born = await fetch(`http://127.0.0.1:${http.port}/run`, {
      method: "POST",
      body: JSON.stringify({ head: "main", value: "You are a line.", input: "greet", name: "workers/door-line", wait: true }),
    })
    assert.equal(born.status, 202)
    assert.ok(JSON.stringify(await born.json()).includes("workers/door-line"))
    const at = await records.snapshot()
    assert.equal(at.head(headNameFrom("workers/door-line"))?.status, "open", "the head stands, born at the door")
    // §13.3 THE ONE FOOTPRINT: the door's run lands the same sys_run
    // call/result pair a model pass would land — the spawn is visible
    // where it happened, and the glass's head chip derives from this
    // one record (a door that left the chain untouched once made the
    // call button's line invisible in its own history).
    const ack = at.block(at.head(main)!.tip)!
    assert.equal((ack.payload as { role?: string; head?: string }).role, "tool_result")
    assert.equal((ack.payload as { head?: string }).head, "workers/door-line", "the caller's chain carries the door's own sys_run footprint")
    // A run without an opening ask refuses teachably — a head with no
    // first input is never scheduled and never appears.
    const ghost = await fetch(`http://127.0.0.1:${http.port}/run`, { method: "POST", body: JSON.stringify({ head: "main", value: "x" }) })
    assert.equal(ghost.status, 400)
  } finally {
    await http.close()
  }
})

test("docs/LIVE.md: POST /close ends a head deterministically at the door — the one close mechanism, a daemon's closure QUIET (nobody awaits it), idempotent", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "root" }] },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const machine = new Machine({ now: () => Date.now(), records, blobs, model: new OnceModel(), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    await fetch(`http://127.0.0.1:${http.port}/run`, {
      method: "POST",
      body: JSON.stringify({ head: "main", value: "a line", input: "open", name: "workers/closable", wait: true }),
    })
    // §10.6 THE COMMIT ANNOUNCES ITSELF: the door's close is a commit
    // outside any settlement — its own HeadChange derives the notices,
    // no author remembers to emit them.
    const notices: string[] = []
    const unsubscribe = machine.observation.subscribe((notice) => notices.push(notice.kind))
    const closed = await fetch(`http://127.0.0.1:${http.port}/close`, { method: "POST", body: JSON.stringify({ head: "workers/closable" }) })
    assert.equal(closed.status, 202)
    assert.ok(notices.includes("graph") && notices.includes("queue"), "the close announces itself — a silent write strands every mirror")
    unsubscribe()
    const at = await records.snapshot()
    assert.equal(at.head(headNameFrom("workers/closable"))?.status, "closed", "the door closed the head")
    // THE FORK OF THE CLOSURE (§6.7): a daemon is awaited by nobody —
    // its close is a fact of the record, never a delivery, so no pass
    // is spent on the caller to acknowledge a hang-up.
    assert.ok(
      ![...at.blockIds()].some((id) => JSON.stringify(at.block(id)?.provenance ?? null).includes('"op":"closure"')),
      "a daemon's closure delivers nothing — the record already states the close",
    )
    assert.equal(at.head(main)?.inputQueue.length ?? 0, 0, "no input lands on the caller for a quiet close")
    // §7.2/§10.D2 THE ONE FOOTPRINT: the door's close stamps the same
    // machine-authored sys_close pair the model's gesture leaves — a
    // door-closed head's chain once simply stopped, and no reader
    // could tell a hang-up from a crash.
    const closedTip = at.head(headNameFrom("workers/closable"))?.tip
    const stamped = closedTip === undefined ? undefined : at.block(closedTip)
    assert.ok(stamped !== undefined && JSON.stringify(stamped.payload).includes('"closed"'), "the closing chain ends at the door's own sys_close result")
    assert.equal(stamped?.provenance.kind, "adapter", "the footprint wears the door's provenance")
    // Idempotent: a second close states the fact, never faults.
    const again = await fetch(`http://127.0.0.1:${http.port}/close`, { method: "POST", body: JSON.stringify({ head: "workers/closable" }) })
    assert.equal(again.status, 202)
    assert.ok(JSON.stringify(await again.json()).includes("already-closed"))
    // §10.D4: an unknown head is 404 from EVERY door — /close once
    // answered 400 here and this witness pinned the lie.
    const ghost = await fetch(`http://127.0.0.1:${http.port}/close`, { method: "POST", body: JSON.stringify({ head: "workers/ghost" }) })
    assert.equal(ghost.status, 404)
    assert.equal((((await ghost.json()) as { fault?: { code?: string } }).fault ?? {}).code, "head_unknown")
  } finally {
    await http.close()
  }
})

test("§10.22 the model doors: GET /models serves the catalog, /heads rides each head's resolved model, POST /model selects on a standing head and the change is immediate", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: [{ kind: "text", text: "identity" }] },
    provenance: { kind: "machine", data: { op: "seed" } },
    parents: [],
  })
  await records.commit({ blocks: [root], headChanges: [Head.create(main, root.id)] })
  const catalogued: Model = {
    generate: () => new OnceModel().generate(),
    card: async (ref) => (ref.model === "fake-2" ? { contextWindow: 9, temperature: false } : undefined),
    list: async () => [
      { ref: { provider: "fake", model: "fake-1" } },
      { ref: { provider: "fake", model: "fake-2" }, card: { contextWindow: 9, temperature: false } },
    ],
  }
  const machine = new Machine({
    now: () => Date.now(),
    records,
    blobs,
    model: catalogued,
    config,
    providers: ["fake"],
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  const http = await startHttp({ records, blobs, machine, port: 0 })
  try {
    const base = `http://127.0.0.1:${http.port}`
    // The catalog door — the picker's one source.
    const models = (await (await fetch(`${base}/models`)).json()) as JsonValue
    assert.ok(isJsonObject(models) && Array.isArray(models["models"]))
    assert.equal(models["models"].length, 2)
    const second = models["models"][1] as { provider: string; model: string; card?: { temperature?: unknown } }
    assert.equal(second.model, "fake-2")
    assert.equal(second.card?.temperature, false, "the card's facts ride the wire")
    // The head's row states the RESOLVED default before any selection.
    const before = (await (await fetch(`${base}/heads`)).json()) as { heads: readonly { name: string; model?: { model: string } }[] }
    assert.equal(before.heads[0]?.model?.model, "fake-1", "the composition default resolves and is served")
    // The selection door — immediate: the very next read shows it.
    const picked = await fetch(`${base}/model`, { method: "POST", body: JSON.stringify({ head: "main", config: { model: { provider: "fake", model: "fake-2" } } }) })
    assert.equal(picked.status, 202)
    const after = (await (await fetch(`${base}/heads`)).json()) as { heads: readonly { model?: { model: string } }[] }
    assert.equal(after.heads[0]?.model?.model, "fake-2", "the standing head now resolves the picked model")
    // The fence refuses an unmounted provider with its teaching.
    const ghost = await fetch(`${base}/model`, { method: "POST", body: JSON.stringify({ head: "main", config: { model: { provider: "ghost", model: "g" } } }) })
    assert.equal(ghost.status, 400)
    const refusal = (await ghost.json()) as { fault?: { code?: string } }
    assert.equal(refusal.fault?.code, "model_provider_unadmitted")
    // Clear returns the default.
    const cleared = await fetch(`${base}/model`, { method: "POST", body: JSON.stringify({ head: "main", config: null }) })
    assert.equal(cleared.status, 202)
    const restored = (await (await fetch(`${base}/heads`)).json()) as { heads: readonly { model?: { model: string } }[] }
    assert.equal(restored.heads[0]?.model?.model, "fake-1")
  } finally {
    await http.close()
  }
})
