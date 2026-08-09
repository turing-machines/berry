import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { makeServer } from "../../server/http.ts"
import { EventHub } from "../../server/events.ts"
import { ScriptedLlm, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, waitFor } from "../helpers/rig.ts"

/**
 * The byte door's own law: text SAYS its encoding. The graph stores UTF-8,
 * and a browser handed text/html without a charset guesses Latin-1 — a
 * live screen showed its Russian title as "ÐœÐ¸Ð½Ð¸". Bytes that are not
 * text keep exactly the type their launch declared; nothing is sniffed.
 */
test("text leaves the byte door saying utf-8; other bytes keep their exact type", async () => {
  const llm = new ScriptedLlm([turn([say("ready")])])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "hello")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  // Attachments are the ordinary door bytes enter by; the ids come back
  // through the message that carries them.
  const landed = await rig.machine.submitComposite(MAIN, "three files", [
    { bytes: new TextEncoder().encode("<!doctype html><h1>Hi there</h1>"), mediaType: "text/html", label: "page" },
    { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mediaType: "image/png", label: "shot" },
    { bytes: new TextEncoder().encode("plain"), mediaType: "application/json", label: "note" },
  ])
  const carried = (await rig.machine.block(landed))!.payload as { parts: { kind: string; block?: string }[] }
  const [page, binary, stated] = carried.parts.flatMap((part) => (part.kind === "block" ? [part.block!] : []))

  const server = makeServer(rig.machine, new EventHub(), { root: MAIN, model: "test" })
  server.listen(0)
  await once(server, "listening")
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  try {
    const html = await fetch(`${base}/blobs/${page!}`)
    assert.equal(html.headers.get("content-type"), "text/html; charset=utf-8")
    const served = await html.text()
    assert.ok(served.startsWith("<!doctype html>"), "the document parses as the author wrote it")
    assert.ok(served.includes("<h1>Hi there</h1>"), "the author's bytes stand")
    // A LIVE PAGE GETS EYES: what fails inside it comes back to its author
    // instead of dying in a console nobody has open. A live tape watched a
    // model spend ten passes guessing at a black screen.
    assert.ok(served.includes("unhandledrejection"), "the door hands every page its prelude")

    // A screen is an APPLICATION in the user's own space: no content
    // policy cages what it loads. The walls taught nothing but detours on
    // live tapes — storage throwing at code every model writes by prior,
    // 'self' matching nothing and blocking a tree's own sibling files. A
    // hosted deployment draws its wall around the whole machine.
    assert.equal(html.headers.get("content-security-policy"), null)
    // And it may be EMBEDDED by the surface that hosts it. The surface and
    // this door are different origins by construction — the app is served
    // from its own port — so a same-origin-only frame rule forbids the one
    // host a screen has: a live session showed "refused to connect" in the
    // pane while the same URL opened fine in a tab.
    assert.equal(html.headers.get("x-frame-options"), null)

    const png = await fetch(`${base}/blobs/${binary!}`)
    assert.equal(png.headers.get("content-type"), "image/png", "bytes that are not text are never relabeled")
    // Bytes that are not a screen carry no screen policy.
    assert.equal(png.headers.get("content-security-policy"), null)

    // Text is not only text/*: the structured types a screen fetches read
    // as text too, and a guess would mangle them the same way.
    const structured = await fetch(`${base}/blobs/${stated!}`)
    assert.equal(structured.headers.get("content-type"), "application/json; charset=utf-8")
  } finally {
    server.close()
  }
})
