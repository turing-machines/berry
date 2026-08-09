import { test } from "node:test"
import assert from "node:assert/strict"
import { ScriptedLlm, contextHas, say, turn } from "../helpers/scripted-llm.ts"
import { MAIN, makeRig, testSeed, walkPath, waitFor } from "../helpers/rig.ts"
import { screenPackageLine } from "../../aci/written-screen.ts"

/**
 * THE CLASS, off a live tape: the model delivered its comet by writing the
 * package announcement its window had shown it for the previous screen — a
 * CONFABULATED manifest id wrapped around the REAL blob id the machine had
 * given it — and the machine settled the claim as inert prose. No package
 * existed; "To show it again" stood on the eternal record over an address
 * that names NOTHING; the pane survived only because a lone text/html blob
 * happened to stand as the newest screen.
 *
 * The law these witnesses pin: REPLAYING ONE'S OWN WINDOW IS A LAWFUL ACT.
 * An echoed announcement is resolved against the graph — a standing
 * manifest is pinned, real file pins mint the true package, and a claim
 * naming nothing keeps its words and reaches its author as a fault.
 */

const FAKE = `sha256:${"f".repeat(64)}`

const plantScreenBlob = async (rig: ReturnType<typeof makeRig>): Promise<string> => {
  const bytes = new TextEncoder().encode("<!doctype html><title>t</title>comet")
  const submitted = await rig.machine.submitComposite(MAIN, "the file", [
    { bytes, mediaType: "text/html", label: "index.html" },
  ])
  const snapshot = await rig.records.snapshot()
  const message = (await rig.records.getBlock(snapshot, submitted))!
  const parts = (message.payload as { parts: readonly { kind: string; block?: string }[] }).parts
  return parts.find((part) => part.kind === "block")!.block!
}

const reportsOf = async (rig: ReturnType<typeof makeRig>): Promise<string[]> => {
  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const bodies: string[] = []
  for (const entry of path) {
    for (const part of (entry.payload as { parts?: { kind: string; block?: string }[] }).parts ?? []) {
      if (part.kind !== "block" || part.block === undefined) continue
      const referenced = await rig.machine.block(part.block as never)
      if (referenced !== undefined) bodies.push(JSON.stringify(referenced.payload))
    }
  }
  return bodies
}

test("an echo around real pins mints the true package, and the confabulated id never lands", async () => {
  // The tape, exactly: import the page as a blob, then "deliver" it by
  // writing the announcement with an invented manifest id around the real
  // blob id, prose following.
  let delivery = ""
  const llm = new ScriptedLlm([
    turn([say("importing first")]),
    turn(() => [say(delivery)], contextHas("now deliver")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make a page")
  await waitFor(async () => llm.remaining() === 1)
  await rig.machine.idle()

  const imported = await plantScreenBlob(rig)
  await rig.machine.idle()
  delivery = `${screenPackageLine(FAKE, "index.html", [{ path: "index.html", block: imported }])}\n\nThe comet, fixed.`
  await rig.machine.submit(MAIN, "now deliver")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const written = path.filter((entry) => entry.role === "assistant").at(-1)!
  const parts = (written.payload as { parts: { kind: string; block?: string; text?: string }[] }).parts
  // The record holds the TRUE manifest where the claim stood, words intact
  // around it.
  const manifest = parts.find((part) => part.kind === "block")!.block!
  const held = (await rig.machine.screenPackage(manifest as never))!
  assert.equal(held.entry, "index.html")
  assert.deepEqual(held.files, [{ path: "index.html", block: imported }])
  assert.ok(
    parts.some((part) => part.kind === "text" && (part.text ?? "").includes("The comet, fixed.")),
    "the prose after the announcement keeps its side",
  )
  // The confabulated id stands NOWHERE on the record, and nothing faulted.
  const record = JSON.stringify(path.map((entry) => entry.payload))
  assert.ok(!record.includes(FAKE), "a confabulated address never lands")
  assert.ok(!record.includes("screen_claim_unbacked"), "a mintable claim owes no fault")
})

test("an echo of a standing manifest is a pin of it, not a second package", async () => {
  const packaged = [
    "Here is the app.",
    "",
    "```html screen path=index.html",
    "<!doctype html><h1>app</h1>",
    "```",
    "",
    "Press it.",
  ].join("\n")
  let echo = ""
  const llm = new ScriptedLlm([
    turn([say(packaged)]),
    turn(() => [say(echo)], contextHas("show it again")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "build me an app")
  await waitFor(async () => llm.remaining() === 1, 15_000)
  await rig.machine.idle()

  const first = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const settled = first.find((entry) => entry.role === "assistant")!
  const manifest = (settled.payload as { parts: { kind: string; block?: string }[] }).parts.find(
    (part) => part.kind === "block",
  )!.block!
  const held = (await rig.machine.screenPackage(manifest as never))!
  echo = screenPackageLine(manifest, held.entry, held.files)
  await rig.machine.submit(MAIN, "show it again")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const again = path.filter((entry) => entry.role === "assistant").at(-1)!
  const parts = (again.payload as { parts: { kind: string; block?: string }[] }).parts
  // The SAME address: re-showing re-points at the manifest that stands.
  assert.deepEqual(parts, [{ kind: "block", block: manifest }])
})

test("a claim naming nothing keeps its words and reaches its author as a fault", async () => {
  const ghost = `sha256:${"e".repeat(64)}`
  const claim = screenPackageLine(FAKE, "index.html", [{ path: "index.html", block: ghost }])
  const llm = new ScriptedLlm([
    turn([say(`${claim}\n\nEnjoy the comet.`)]),
    turn([say("nothing stood behind it; writing the fences now")], contextHas("screen_claim_unbacked")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "ship it")
  await waitFor(async () => llm.remaining() === 0, 15_000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const written = path.find((entry) => entry.role === "assistant")!
  const parts = (written.payload as { parts: { kind: string; text?: string }[] }).parts
  // The words stand exactly as written: no block was blessed for them.
  assert.ok(
    parts.some((part) => part.kind === "text" && (part.text ?? "").includes("[screen package")),
    "a refused claim is not tidied away",
  )
  const report = (await reportsOf(rig)).find((body) => body.includes("screen_claim_unbacked"))
  assert.ok(report !== undefined, "the author is told at the point of failure")
  assert.ok(report.includes(ghost), "the ids that name nothing are named")
  assert.match(report, /marked fences/, "and the mending act with them")
})

test("an echoed blob descriptor line is a pin of that blob", async () => {
  let delivery = ""
  const llm = new ScriptedLlm([
    turn([say("importing first")]),
    turn(() => [say(delivery)], contextHas("now deliver")),
  ])
  const rig = makeRig(llm)
  await rig.machine.start(testSeed())
  await rig.machine.submit(MAIN, "make a page")
  await waitFor(async () => llm.remaining() === 1)
  await rig.machine.idle()

  const imported = await plantScreenBlob(rig)
  await rig.machine.idle()
  delivery = `Here it is:\n\n[blob block ${imported}: text/html, 36 bytes — address this block id]`
  await rig.machine.submit(MAIN, "now deliver")
  await waitFor(async () => llm.remaining() === 0, 8000)
  await rig.machine.idle()

  const path = await walkPath(rig.records, (await rig.machine.head(MAIN))!.tip)
  const written = path.filter((entry) => entry.role === "assistant").at(-1)!
  const parts = (written.payload as { parts: { kind: string; block?: string; text?: string }[] }).parts
  assert.deepEqual(parts, [
    { kind: "text", text: "Here it is:\n\n" },
    { kind: "block", block: imported },
  ])
})
