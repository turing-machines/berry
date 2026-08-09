import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { makeServer } from "../../server/http.ts"
import { EventHub } from "../../server/events.ts"
import { ScriptedLlm, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"
import { buildFeed, type Screen } from "../../app/src/feed.ts"

/**
 * The ceiling this lifts: a screen written as ONE self-contained file has
 * no directory around it, so `./app.js` resolves to nothing and dies
 * silently. A package gives it an origin — the manifest block — and the
 * paths its own source already uses resolve to its own files.
 *
 * Nothing new in the machine: the files are blobs, the manifest is a
 * message, the address is a path. The witness runs the whole road — the
 * model's words, the settled record, the door, and the chip.
 */
const PACKAGE = [
  "Here is the app.",
  "",
  "```html screen path=index.html",
  '<!doctype html><meta charset="utf-8"><script type="module" src="./app.js"></script>',
  "```",
  "",
  "```js screen path=app.js",
  "import { greet } from './lib/greet.js'",
  "document.body.textContent = greet('world')",
  "```",
  "",
  "```js screen path=lib/greet.js",
  "export const greet = (who) => `hello, ${who}`",
  "```",
  "",
  "Press it and see.",
].join("\n")

test("a package settles as one manifest and serves its files from its own origin", async () => {
  const llm = new ScriptedLlm([turn([say(PACKAGE)])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "build me an app")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const written = path.find((entry) => entry.role === "assistant")!
  const parts = (written.payload as { parts: { kind: string; block?: string; text?: string }[] }).parts
  // The words keep their side and the package stands between them as ONE
  // part: three files, one address.
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["text", "block", "text"],
  )
  const manifest = parts[1]!.block!
  const held = await rig.machine.screenPackage(manifest as never)
  assert.ok(held !== undefined, "the manifest reads back as a package")
  assert.equal(held.entry, "index.html")
  assert.deepEqual(held.files.map((file) => file.path).sort(), ["app.js", "index.html", "lib/greet.js"])

  const server = makeServer(rig.machine, new EventHub(), { root: MAIN, model: "test" })
  server.listen(0)
  await once(server, "listening")
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  try {
    // Every file by its own path, with the type its fence declared — and a
    // nested path is a path, not a walk of anything.
    const page = await fetch(`${base}/ui/${manifest}/index.html`)
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8")
    assert.match(await page.text(), /src="\.\/app\.js"/)
    const module_ = await fetch(`${base}/ui/${manifest}/app.js`)
    assert.equal(module_.headers.get("content-type"), "text/javascript; charset=utf-8")
    const nested = await fetch(`${base}/ui/${manifest}/lib/greet.js`)
    assert.match(await nested.text(), /export const greet/)

    // The bare address opens the entry, and it does so by ITS PATH: a page
    // served at the directory would resolve its siblings against the wrong
    // origin.
    const bare = await fetch(`${base}/ui/${manifest}/`, { redirect: "manual" })
    assert.equal(bare.status, 302)
    assert.equal(bare.headers.get("location"), `/ui/${manifest}/index.html`)

    // A path nobody wrote is not found — and the answer names what IS in
    // the package instead of leaving the reader guessing.
    const missing = await fetch(`${base}/ui/${manifest}/nope.js`)
    assert.equal(missing.status, 404)
    assert.match(await missing.text(), /available/)
    // A package address that names no package is not a door to blobs.
    const notPackage = await fetch(`${base}/ui/${written.id}/index.html`)
    assert.equal(notPackage.status, 404)
  } finally {
    server.close()
  }

  // The surface sees ONE screen: the package's files never spill into the
  // chat as loose attachments.
  const page = {
    head: { name: MAIN, tip: written.id, epoch: 0, status: "open", inputQueue: [] },
    activity: { busy: false },
    trajectory: [{ id: written.id, type: "message", provenance: { kind: "llm" }, payload: written.payload }],
    linked: Object.fromEntries(
      await Promise.all(
        [manifest, ...held.files.map((file) => file.block)].map(async (id) => {
          const block = (await rig.machine.block(id as never))!
          return [id, { id, type: block.type, payload: block.payload, provenance: block.provenance }]
        }),
      ),
    ),
  }
  const feed = buildFeed(page as never, "chat")
  const screens = feed.filter((row): row is Screen => row.kind === "screen")
  assert.equal(screens.length, 1, "one package, one chip")
  assert.equal(screens[0]!.view.kind === "page" ? screens[0]!.view.item.package : undefined, true)
  assert.equal(screens[0]!.view.kind === "page" ? screens[0]!.view.item.label : undefined, "index.html")
  assert.equal(
    feed.filter((row) => row.kind === "bubble").length,
    2,
    "the words keep their side and no file becomes a tile",
  )
})

test("a package that names a file it does not hold reaches its author, and the package still stands", async () => {
  // The live tape, exactly: index.html pulled ./app.js that was never
  // written into the package. The screen showed a HUD over a dark canvas
  // and nothing else, and the author believed it had shipped three files.
  const half = [
    "Here is the game.",
    "",
    "```html screen path=index.html",
    '<!doctype html><canvas id="c"></canvas><script type="module" src="./app.js"></script>',
    "```",
  ].join("\n")
  const llm = new ScriptedLlm([
    turn([say(half)]),
    turn([say("app.js never went in; writing it into the same package.")], contextHas("package_incomplete")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make me a game")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const bodies: string[] = []
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  const report = bodies.find((body) => body.includes("package_incomplete"))
  assert.ok(report !== undefined, "the browser says it to itself; the author is told here")
  assert.match(report, /"in":"index.html","references":"app.js"/)
  assert.match(report, /path=<path>/, "the mending act is named at the point of failure")

  // The package settled anyway: the bytes are what they are, and half a
  // game is still what its author wrote.
  const written = path.find((entry) => entry.role === "assistant")!
  const parts = (written.payload as { parts: { kind: string; block?: string }[] }).parts
  const manifest = parts.find((part) => part.kind === "block")!.block!
  const held = await rig.machine.screenPackage(manifest as never)
  assert.deepEqual(held?.files.map((file) => file.path), ["index.html"])
})

test("a package file that is already a block is placed, not written again", async () => {
  // The live-tape need: a megabyte of library already imported, wanted in
  // the package beside the page. Re-writing those bytes would mint a
  // second block of the same content and cost the whole megabyte twice.
  const llm = new ScriptedLlm([turn([say("placeholder")])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  // A blob already in the graph, the way bytes actually arrive.
  const landed = await rig.machine.submitComposite(MAIN, "the library", [
    { bytes: new TextEncoder().encode("export const three = 3"), mediaType: "text/javascript", label: "three.js" },
  ])
  const carried = (await rig.machine.block(landed))!.payload as { parts: { kind: string; block?: string }[] }
  const library = carried.parts.find((part) => part.kind === "block")!.block!

  const message = [
    "The app:",
    "",
    "```html screen path=index.html",
    '<!doctype html><script type="module" src="./three.js"></script>',
    "```",
    "",
    "```js screen path=three.js at=" + library,
    "```",
  ].join("\n")
  // The fence names a block that exists only once the rig is running, so
  // the scripted word is patched the way a real pass would have written it.
  ;(llm as unknown as { turns: { events: { delta?: string }[] }[] }).turns[0]!.events[0]!.delta = message

  await rig.machine.submit(MAIN, "assemble it")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const written = path.filter((entry) => entry.role === "assistant").at(-1)!
  const parts = (written.payload as { parts: { kind: string; block?: string }[] }).parts
  const manifest = parts.find((part) => part.kind === "block")!.block!
  const held = (await rig.machine.screenPackage(manifest as never))!
  assert.deepEqual(held.files.map((file) => file.path).sort(), ["index.html", "three.js"])
  // The SAME block, not a copy of its bytes.
  assert.equal(held.files.find((file) => file.path === "three.js")?.block, library)
  // And the package is complete: what it names, it holds.
  assert.ok(
    !JSON.stringify(path.map((entry) => entry.payload)).includes("package_incomplete"),
    "a package that holds what it names owes no report",
  )
})

test("a file with no bytes and no readable source is refused, not shipped as an empty page", async () => {
  // THE LIVE TAPE: the model imported its page as a block, then named that
  // block in a package fence with an empty body — and spelled the id in a
  // way the reader did not take. The naming vanished, the empty body
  // settled as a ZERO-BYTE text/html file, the package shipped it, and the
  // pane opened a blank screen. Nobody was told anything; the model's next
  // act was to create a file called `maze.html.at`.
  const written = [
    "Here it is.",
    "",
    "```html screen path=index.html at=9ab655c1",
    "```",
  ].join("\n")
  const llm = new ScriptedLlm([
    turn([say(written)]),
    turn([say("naming it properly now")], contextHas("screen_file_empty")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "show me the page")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const bodies: string[] = []
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  const report = bodies.find((body) => body.includes("screen_file_empty"))
  assert.ok(report !== undefined, "an empty success is the one answer a defect must never get")
  assert.match(report, /"path":"index.html"/)
  assert.match(report, /"named":"9ab655c1"/, "what the author actually wrote, so the mistake is nameable")
  assert.match(report, /at=sha256:<64 hex digits>/, "and the spelling that works")
  // Nothing empty stands anywhere: no zero-byte blob, no package holding one.
  const blobs = path.filter((entry) => (entry.payload as { size?: number }).size === 0)
  assert.deepEqual(blobs, [], "a zero-byte page is not a page")
})

test("a pathless fence naming a block is a pin: the named screen shows, and nothing empty lands", async () => {
  // THE LIVE TAPE, exactly: the model imported its page as a blob, then
  // wrote ```html screen at=<that blob>``` with an empty body — the
  // fence-form pin. The naming was dropped for lacking a path, and the
  // empty body settled as a ZERO-BYTE text/html blob that opened as a
  // blank pane. What the author named is never dropped.
  let imported = ""
  const llm = new ScriptedLlm([
    turn([say("importing first")]),
    turn(
      () => [say(["Here it is again:", "", `\`\`\`html screen at=${imported}`, "```"].join("\n"))],
      contextHas("now pin it"),
    ),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make a page")
  await waitFor(async () => llm.remaining() === 1)
  await rig.machine.idle()

  // A real screen blob, standing in the graph as an import would leave it.
  const bytes = new TextEncoder().encode("<!doctype html><title>t</title>live")
  imported = await (async () => {
    const submitted = await rig.machine.submitComposite(MAIN, "the file", [
      { bytes, mediaType: "text/html", label: "index.html" },
    ])
    const snapshot = await rig.records.snapshot()
    const message = (await rig.records.getBlock(snapshot, submitted))!
    const parts = (message.payload as { parts: readonly { kind: string; block?: string }[] }).parts
    return parts.find((part) => part.kind === "block")!.block!
  })()
  await rig.machine.idle()
  await rig.machine.submit(MAIN, "now pin it")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const pinned = path.find((entry) => entry.role === "assistant" && JSON.stringify(entry.payload).includes(imported))
  assert.ok(pinned !== undefined, "the assistant message references the block the author named")
  // And no zero-byte page exists anywhere on the record.
  const snapshot = await rig.records.snapshot()
  let cursor: string | undefined = (await rig.machine.head(MAIN))!.tip
  while (cursor !== undefined) {
    const block = await rig.records.getBlock(snapshot, cursor as never)
    if (block === undefined) break
    if (block.type === "blob") assert.notEqual((block.payload as { size?: number }).size, 0, "no empty page lands")
    cursor = block.parents[0]
  }
})

test("a lone page's relative references are told at settle, before anyone watches a broken screen", async () => {
  // THE LIVE TAPE: the model wrote index.html and game.js to the
  // workspace, then shipped the page ALONE as a fenced screen still
  // pulling ./game.js. The user watched a dark screen for the whole
  // runtime fault round-trip — while the settlement had known from the
  // first byte that a lone file has no directory.
  const alone = [
    "The game:",
    "",
    "```html screen",
    '<!doctype html><canvas id="c"></canvas><script src="./game.js"></script>',
    "```",
  ].join("\n")
  const llm = new ScriptedLlm([
    turn([say(alone)]),
    turn([say("packaging it properly")], contextHas("screen_references_siblings")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "ship the game")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const bodies: string[] = []
  for (const entry of path) {
    for (const part of ((entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? [])) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  const report = bodies.find((body) => body.includes("screen_references_siblings"))
  assert.ok(report !== undefined, "the settlement says what it knows, when it knows it")
  assert.match(report, /"game\.js"/, "the reference that will not load, by name")
  assert.match(report, /one PACKAGE/, "and the mending road")
  // A page whose references are absolute or external is left in peace.
  const clean = [
    "```html screen",
    '<!doctype html><script src="/blobs/sha256:aa"></script><script src="https://unpkg.com/three"></script>',
    "```",
  ].join("\n")
  // No report means no second wake: the machine lawfully sleeps.
  const quiet = new ScriptedLlm([turn([say(clean)])])
  const calm = makeRig(quiet)
  await calm.machine.start(testSeed())
  await calm.machine.submit(MAIN, "ship it")
  await waitFor(async () => quiet.remaining() === 0, 15_000)
  await calm.machine.idle()
  const calmPath = await walkPath(calm.records, (await calm.machine.head(MAIN))!.tip)
  assert.ok(
    !JSON.stringify(calmPath.map((entry) => entry.payload)).includes("screen_references_siblings"),
    "absolute and external references are lawful on a lone page",
  )
})
