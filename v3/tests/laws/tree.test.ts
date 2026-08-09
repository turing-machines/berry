import { test } from "node:test"
import assert from "node:assert/strict"
import { readTree, treePayload } from "../../aci/tree.ts"
import { byteDeclaration, danglingReferences, screenEntryOf, splitWrittenScreens } from "../../aci/written-screen.ts"

/**
 * A FILE TREE — the machine's git-tree: many files as ONE block. For a
 * screen it lifts the one-self-contained-file ceiling (an origin of its
 * own, so relative paths resolve); the shape itself is neutral — the
 * manifest pattern the contract carries for every bundle of files: one
 * message, a map of paths to positions, and the file parts in that order.
 */
const block = (n: string) => `sha256:${n.repeat(64).slice(0, 64)}`

test("a file declares its path and its type in the fence that carries it", () => {
  // The declaration is words in any order: a model writes them as it
  // pleases, and the path names the type when the language does not.
  assert.deepEqual(byteDeclaration("html screen"), { mediaType: "text/html" })
  assert.deepEqual(byteDeclaration("js screen path=scene.js"), { mediaType: "text/javascript", path: "scene.js" })
  assert.deepEqual(byteDeclaration("screen file=\"lib/util.js\""), { mediaType: "text/javascript", path: "lib/util.js" })
  assert.deepEqual(byteDeclaration("screen style.css"), { mediaType: "text/css", path: "style.css" })
  assert.deepEqual(byteDeclaration("css screen path=style.css"), { mediaType: "text/css", path: "style.css" })
  // A path that could climb out of its tree is not a path: refused
  // where it is read, so no door downstream must remember to check.
  assert.deepEqual(byteDeclaration("js screen path=../secrets.js"), { mediaType: "text/javascript" })
  assert.deepEqual(byteDeclaration("js screen path=/etc/passwd"), { mediaType: "text/javascript" })
  // An unmarked fence declares nothing at all, whatever it holds.
  assert.equal(byteDeclaration("js path=scene.js"), undefined)
  // A marked fence in a language that is not bytes stays an interface.
  assert.equal(byteDeclaration("json screen"), undefined)
})

test("files written with paths gather into ONE tree; a file without a path stands alone", () => {
  const message = [
    "Here it is:",
    "",
    "```html screen path=index.html",
    "<!doctype html><script type=module src=./app.js></script>",
    "```",
    "",
    "```js screen path=app.js",
    "console.log('hi')",
    "```",
    "",
    "And a page by itself:",
    "",
    "```html screen",
    "<!doctype html><h1>alone</h1>",
    "```",
  ].join("\n")
  const runs = splitWrittenScreens(message)
  assert.deepEqual(
    runs.map((run) => (run.kind === "screen" ? `${run.mediaType}:${run.path ?? "-"}` : run.kind)),
    ["text", "text/html:index.html", "text/javascript:app.js", "text", "text/html:-"],
  )
})

test("a manifest is one address for many files, and cannot half-exist", () => {
  const payload = treePayload([
    { path: "index.html", block: block("a") },
    { path: "app.js", block: block("b") },
  ])
  const read = readTree(payload)!
  assert.equal(screenEntryOf(read.files), "index.html")
  assert.deepEqual([...read.files], [["index.html", block("a")], ["app.js", block("b")]])

  // The values INDEX the parts; they are not disguised block ids, and an
  // index that points at no part makes the whole manifest unreadable —
  // a tree is one thing or nothing.
  assert.equal(readTree({ role: "assistant", parts: [{ kind: "json", value: { tree: { "a.js": 7 } } }, { kind: "block", block: block("a") }] } as never), undefined)
  assert.equal(readTree({ role: "assistant", parts: [{ kind: "json", value: { tree: {} } }, { kind: "block", block: block("a") }] } as never), undefined)
  // A path that climbs is refused where the tree is read.
  assert.equal(
    readTree({ role: "assistant", parts: [{ kind: "json", value: { tree: { "../x.js": 0 } } }, { kind: "block", block: block("a") }] } as never),
    undefined,
  )
  // An ordinary message is not a tree.
  assert.equal(readTree({ role: "assistant", parts: [{ kind: "text", text: "hello" }] } as never), undefined)
})

test("the entry is the SCREEN door's reading: the page a bare address opens, and files alone wear no face", () => {
  const withIndex = readTree(treePayload([{ path: "app.js", block: block("b") }, { path: "index.html", block: block("a") }]))!
  assert.equal(screenEntryOf(withIndex.files), "index.html", "index.html wins wherever it stands")
  const onePage = readTree(treePayload([{ path: "docs/guide.html", block: block("c") }]))!
  assert.equal(screenEntryOf(onePage.files), "docs/guide.html", "the only page is the entry")
  const noPage = readTree(treePayload([{ path: "data.json", block: block("d") }]))!
  assert.equal(screenEntryOf(noPage.files), undefined)
})

test("a file already in the graph takes its place in a tree by path", () => {
  // The live-tape class: the model had imported a megabyte of library as a
  // blob, wanted it in the tree beside its page, and — finding no road
  // — invented an envelope of its own, which the machine dutifully turned
  // into a page of raw JSON standing in the pane. One mechanism, two
  // sources: the bytes are in the fence, or they are already a block.
  const held = `sha256:${"a".repeat(64)}`
  assert.deepEqual(byteDeclaration(`js screen path=three.module.js at=${held}`), {
    mediaType: "text/javascript",
    path: "three.module.js",
    at: held,
  })
  assert.deepEqual(byteDeclaration(`screen path=lib/three.js block=${held}`), {
    mediaType: "text/javascript",
    path: "lib/three.js",
    at: held,
  })
  // A pathless fence naming a block is a PIN of that block: what the
  // author named is never dropped — a live tape wrote exactly this form,
  // the naming fell, and the empty body settled as a zero-byte page.
  assert.deepEqual(byteDeclaration(`html screen at=${held}`), { mediaType: "text/html", at: held })
  // Only a real address is an address — and a near miss is an ATTEMPT,
  // kept verbatim rather than dropped. A live tape watched a model name a
  // block it had just imported, watched the word fall on the floor, and
  // watched the empty fence body settle as a zero-byte page.
  assert.deepEqual(byteDeclaration("js screen path=app.js at=whatever"), {
    mediaType: "text/javascript",
    path: "app.js",
    unreadableAt: "whatever",
  })

  const runs = splitWrittenScreens(`\`\`\`js screen path=three.module.js at=${held}\n\`\`\``)
  assert.deepEqual(runs, [{ kind: "screen", html: "", mediaType: "text/javascript", path: "three.module.js", at: held }])
})

test("a tree that names a file it does not hold tells its author", () => {
  // The live tape: a game whose index.html pulled ./app.js that was never
  // written into the tree. The user got a dark screen with a HUD and no
  // game; the author believed it had shipped three files.
  const page = [
    '<!doctype html><script type="importmap">{"imports":{"three":"/blobs/sha256:abc"}}</script>',
    '<link rel="stylesheet" href="./style.css">',
    '<script type="module" src="./app.js"></script>',
  ].join("\n")
  const missing = danglingReferences([{ path: "index.html", text: page }], new Set(["index.html"]))
  assert.deepEqual(missing, [
    { from: "index.html", target: "style.css" },
    { from: "index.html", target: "app.js" },
  ])

  // What the tree HOLDS is not missing, and an absolute address is the
  // graph's own — a tree never owns /blobs/<id>.
  assert.deepEqual(danglingReferences([{ path: "index.html", text: page }], new Set(["index.html", "style.css", "app.js"])), [])
  assert.deepEqual(
    danglingReferences([{ path: "a.js", text: 'import x from "https://cdn/x.js"; import y from "/blobs/sha256:abc"' }], new Set(["a.js"])),
    [],
  )
  // Every other scheme is somewhere else too, and none of them is a file
  // this tree forgot to write.
  for (const target of ["mailto:a@b.c", "data:text/plain,hi", "javascript:void(0)", "#anchor"]) {
    assert.deepEqual(
      danglingReferences([{ path: "index.html", text: `<a href="${target}">x</a>` }], new Set(["index.html"])),
      [],
      `${target} is not a missing file`,
    )
  }
  // A static import inside a file of the tree counts as much as a src.
  assert.deepEqual(danglingReferences([{ path: "app.js", text: 'import { greet } from "./lib/greet.js"' }], new Set(["app.js"])), [
    { from: "app.js", target: "lib/greet.js" },
  ])
  // What is built at runtime is not guessed at: a fact invented here
  // would be worse than the silence.
  assert.deepEqual(danglingReferences([{ path: "a.js", text: 'const url = "./" + name + ".js"' }], new Set(["a.js"])), [])
})

test("a bare module specifier is the import map's word, never a missing file", () => {
  // THE CLASS: a working page importing "three" through its own import map
  // drew tree_incomplete, and a live model rewrote a correct page twice
  // chasing a file that was never missing. A specifier is a URL only when
  // it starts with ./, ../ or / — everything else belongs to the import
  // map, and a fact invented here is worse than the silence.
  const page = [
    '<script type="importmap">{"imports":{"three":"https://unpkg.com/three/build/three.module.js"}}</script>',
    "<script type=\"module\">import * as THREE from 'three'; import('three/addons'); import { x } from './app.js'</script>",
    '<link href="style.css" rel="stylesheet">',
  ].join("\n")
  const missing = danglingReferences([{ path: "index.html", text: page }], new Set(["index.html"]))
  assert.deepEqual(
    missing,
    [
      { from: "index.html", target: "style.css" },
      { from: "index.html", target: "app.js" },
    ],
    "relative references are real; bare specifiers never are",
  )
})
