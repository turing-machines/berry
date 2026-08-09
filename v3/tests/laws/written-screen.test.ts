import { test } from "node:test"
import assert from "node:assert/strict"
import {
  SCREEN_MEDIA_TYPE,
  byteDeclaration,
  echoedProjectionLine,
  fenceMark,
  findEchoedProjection,
  screenTreeLine,
  splitWrittenScreens,
} from "../../aci/written-screen.ts"

/**
 * The page's half of the road a card already had. The class this kills was
 * read off a live tape: asked to SHOW how it works with generated
 * interfaces, the model drew the card live — one envelope in its words —
 * and demonstrated the page as source, because a page could only become
 * bytes through the workspace. Two acts against zero decides which lane a
 * model uses; the mark makes them cost the same.
 */
test("a fence marked screen is a page; a plain fence is source", () => {
  const runs = splitWrittenScreens('Here it is:\n\n```html screen\n<!doctype html>\n<h1>hi</h1>\n```\n\nPress it.')
  assert.deepEqual(runs, [
    { kind: "text", text: "Here it is:\n" },
    { kind: "screen", html: "<!doctype html>\n<h1>hi</h1>", mediaType: SCREEN_MEDIA_TYPE },
    { kind: "text", text: "\nPress it." },
  ])
  // The bytes wear the type a screen is: one self-contained document.
  assert.equal(SCREEN_MEDIA_TYPE, "text/html")

  // Without the mark it is the model showing source — the very act the
  // live tape needed while explaining both lanes in one answer.
  const shown = 'Look:\n\n```html\n<!doctype html>\n<h1>hi</h1>\n```'
  assert.deepEqual(splitWrittenScreens(shown), [{ kind: "text", text: shown }])

  // The declaration reads in the orders and casings a model actually
  // writes: the MARK says "an act, not an example", the LANGUAGE says the
  // content is bytes.
  for (const info of ["html screen", "screen html", "HTML SCREEN", "screen xhtml"]) {
    const marked = splitWrittenScreens("a\n\n```" + info + "\n<h1>x</h1>\n```\n\nb")
    assert.deepEqual(
      marked.map((run) => run.kind),
      ["text", "screen", "text"],
      `the declaration went unread in "${info}"`,
    )
  }
  // A word that merely contains the mark is not the mark.
  assert.equal(splitWrittenScreens("```screenshot\n<h1>x</h1>\n```").length, 1)
  assert.deepEqual(
    ["html screen", "screen", "json screen", "html", "js"].map((info) => fenceMark(info)),
    ["bytes", "interface", "interface", undefined, undefined],
  )
})

test("a page still being written is not bytes, and its words stay exactly as written", () => {
  // The pass was cut short mid-document. Storing half a page would show a
  // broken screen forever; dropping the words would lose what was said.
  const cut = "Here it is:\n\n```html screen\n<!doctype html>\n<h1>hi</h1>"
  const runs = splitWrittenScreens(cut)
  assert.deepEqual(runs, [
    { kind: "text", text: "Here it is:\n" },
    { kind: "opening", source: "```html screen\n<!doctype html>\n<h1>hi</h1>", html: "<!doctype html>\n<h1>hi</h1>" },
  ])
  // The words come back whole: fence line included, nothing invented, and
  // not one character of the model's own text tidied away.
  assert.equal(runs.map((run) => (run.kind === "screen" ? run.html : run.kind === "text" ? run.text : run.source)).join("\n"), cut)
  assert.deepEqual(splitWrittenScreens("ping\n"), [{ kind: "text", text: "ping\n" }])
})

test("several pages in one message each land, and prose without a page is untouched", () => {
  const two = splitWrittenScreens('one\n\n```html screen\n<h1>a</h1>\n```\n\ntwo\n\n```html screen\n<h1>b</h1>\n```')
  assert.deepEqual(
    two.map((run) => run.kind),
    ["text", "screen", "text", "screen"],
  )
  // Ordinary prose, ordinary code, ordinary JSON: one run, unchanged.
  for (const text of ["just words", "look:\n```js\nconst a = 1\n```", '```json\n{"screen": {"root": "r"}}\n```']) {
    assert.deepEqual(splitWrittenScreens(text), [{ kind: "text", text }])
  }
  assert.deepEqual(splitWrittenScreens(""), [])
})

test("the LANGUAGE decides the lane; the mark only decides act from example", () => {
  // The live-tape class this kills: `screen` is also the ENVELOPE's own
  // key, so a model marking its interface fence had its card lifted out of
  // the message as a page of raw JSON — while its words said "a card,
  // right here in the chat". The first cut of this reader answered by
  // PEEKING INSIDE the fence, and the next tape walked around the peek by
  // writing the spec's body without the envelope key. The declaration is
  // the type: html is bytes, anything else the model marked is an
  // interface, and no body is ever sniffed to decide it.
  const envelope = '{"screen": {"components": [{"id": "a", "type": "text", "text": "hi"}]}}'
  const bare = '{"root": "a", "components": [{"id": "a", "type": "text", "text": "hi"}], "data": {}}'
  for (const body of [envelope, bare, '{"title": "not an interface at all"}']) {
    for (const info of ["json screen", "screen", "screen json"]) {
      const message = "Here:\n\n```" + info + "\n" + body + "\n```\n\nDone."
      const runs = splitWrittenScreens(message)
      assert.deepEqual(
        runs.map((run) => run.kind),
        ["text", "interface", "text"],
        `an interface fence became bytes: ${info}`,
      )
      const fence = runs[1]!
      assert.ok(fence.kind === "interface")
      assert.equal(fence.body, body, "the body is the promise both sides judge, never sniffed to pick the lane")
      // The words survive whole: the source keeps the fence verbatim.
      assert.equal(
        runs.map((run) => (run.kind === "screen" ? run.html : run.kind === "text" ? run.text : run.source)).join("\n"),
        message,
      )
    }
  }
  // A page still lands as bytes, and its body is never read to decide it:
  // a document that happens to hold JSON is still a document.
  const page = 'Here:\n\n```html screen\n<!doctype html>\n<script>const a = {"screen": 1}</script>\n```\n\nDone.'
  assert.deepEqual(
    splitWrittenScreens(page).map((run) => run.kind),
    ["text", "screen", "text"],
  )
})

test("a block id is read as the model copies it, and a near miss is never dropped", () => {
  // THE CLASS, off a live tape: the model named a block it had just
  // imported, the reader did not recognise the spelling, the word fell on
  // the floor — and the EMPTY fence body settled as a zero-byte page which
  // then shipped as a screen. Nobody was told anything, and the model went
  // on to create a file literally called `maze.html.at`.
  const digest = "9".repeat(64)
  // The prefix is the machine's spelling of a sha256, not a fact the author
  // has to carry.
  assert.equal(byteDeclaration(`html screen path=a.html at=sha256:${digest}`)?.at, `sha256:${digest}`)
  assert.equal(byteDeclaration(`html screen path=a.html at=${digest}`)?.at, `sha256:${digest}`)
  assert.equal(byteDeclaration(`html screen path=a.html block="sha256:${digest}"`)?.at, `sha256:${digest}`)
  // A shape that names a block and does not resolve is an ATTEMPT, kept
  // verbatim so the settlement can say what was written.
  assert.deepEqual(byteDeclaration("html screen path=a.html at=9ab655c1"), {
    mediaType: "text/html",
    path: "a.html",
    unreadableAt: "9ab655c1",
  })
  assert.equal(byteDeclaration("html screen path=a.html at=<block id>")?.unreadableAt, "<block")
  // A readable one leaves no complaint behind it.
  assert.equal(byteDeclaration(`html screen path=a.html at=${digest}`)?.unreadableAt, undefined)
})

test("the machine's own announcement reads back as the act it names, in both shapes", () => {
  // THE CLASS, off a live tape: the model delivered its screen by writing
  // the tree announcement its window had shown it for the previous one
  // — a confabulated manifest id wrapped around the REAL blob id the
  // machine had given it — and the claim settled as inert prose teaching
  // a dead address. The projection is a shape the machine reads back:
  // copying one's own window is performing the act, not narrating it.
  const digest = (fill: string): string => `sha256:${fill.repeat(64)}`
  const line = screenTreeLine(digest("a"), "index.html", [
    { path: "index.html", block: digest("b") },
    { path: "lib/greet.js", block: digest("c") },
  ])
  const echo = echoedProjectionLine(line)
  assert.deepEqual(echo, {
    kind: "tree",
    block: digest("a"),
    files: [
      { path: "index.html", block: digest("b") },
      { path: "lib/greet.js", block: digest("c") },
    ],
  })
  // The teaching tail's `at=<block>` placeholder is words, never a pin —
  // only a spelled-out digest names a file. And live echoes drop the
  // closing bracket; the line still reads.
  assert.deepEqual(echoedProjectionLine(line.slice(0, -1)), echo)
  // The blob descriptor line, exactly as the wire prints byte parts.
  assert.deepEqual(echoedProjectionLine(`[blob block ${digest("d")}: text/html, 512 bytes — address this block id]`), {
    kind: "blob",
    block: digest("d"),
    mediaType: "text/html",
  })
  // A mention inside a sentence is words about the shape, not the shape.
  assert.equal(
    findEchoedProjection(`the line [screen tree ${digest("a")}: x at=${digest("b")}] means delivery`),
    undefined,
  )
  // Line-anchored search finds the echo wherever it stands in a message.
  const message = `Fixed it.\n\n${line}\n\nPress it.`
  const found = findEchoedProjection(message)
  assert.ok(found !== undefined)
  assert.equal(message.slice(found.start, found.end), line)
  assert.equal(found.echo.kind, "tree")
  // A path that could climb out of a tree never reads as a file.
  const climbing = echoedProjectionLine(`[screen tree ${digest("a")}: ../evil.js at=${digest("b")}]`)
  assert.deepEqual(climbing, { kind: "tree", block: digest("a"), files: [] })
})
