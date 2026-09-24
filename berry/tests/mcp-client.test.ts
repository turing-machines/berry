import assert from "node:assert/strict"
import test from "node:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { McpClient, OUTPUT_BYTES, READ_PAGES, lines, foldSnapshot } from "../seed/mcp/client.ts"
import { INLINE_BYTES } from "../world/receipt.ts"
import { decodeJson, jsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { HostComputer } from "../adapters/computer/host-computer.ts"
import { BROWSER_OUTPUT } from "../composition/runtime.ts"
import { Browsers } from "../world/browser.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { appendValue } from "../processor/invocation.ts"

/** `server` is the fixture server's own command line after its script: a browser server's names the drive endpoint. */
const fixture = async (t: { after(fn: () => Promise<void>): void }, server: readonly string[] = []) => {
  const root = await mkdtemp(join(tmpdir(), "berry-mcp-"))
  const client = new McpClient(process.execPath, [join(import.meta.dirname, "fixtures/mcp-server.mjs"), ...server], root)
  t.after(async () => { await client.close(); await rm(root, { recursive: true, force: true }) })
  const ready = jsonObject(await client.start(), "ready")
  const call = async (value: Json) => jsonObject(await client.execute(JSON.stringify(value)), "reply")
  return { root, client, ready, call }
}

test("ordinary MCP process negotiates once, traverses the catalog and retains exact foreign arguments", async t => {
  const { ready, call, root } = await fixture(t)
  assert.equal(ready["operational"], false)
  assert.equal(ready["toolCount"], 14, "the server's thirteen tools and the client's own page reader")
  assert.ok((ready["tools"] as Json[]).includes(READ_PAGES), "the reader is offered beside the server's tools")
  assert.deepEqual(ready["required"], { error: { reason: "why it fails" }, browser_read_pages: { urls: "the pages to read, in order", function: "the JavaScript function to run on each page, as browser_evaluate takes it: () => { … } returning a JSON value" } }, "the ready line spells each tool's required arguments, with their meaning, from the running server's schema and the client's own tool")
  const catalog = jsonObject((await call({ id: 0 }))["result"], "catalog")
  assert.deepEqual((catalog["tools"] as Json[]).find(item => jsonObject(item, "tool")["name"] === "error"), { name: "error", description: "error", required: { reason: "why it fails" } })
  const description = jsonObject((await call({ id: 1, describe: "echo" }))["result"], "description")
  assert.deepEqual(description["inputSchema"], { type: "object" })
  assert.equal((await call({ id: 2, tool: "missing", args: {} }))["ok"], false)
  assert.equal((await call({ id: 3, args: {} }))["ok"], false)
  const args = { text: "中文 🚀\r\n  It's someone’s text\t", number: 1, flag: false, nested: [null, "1"] }
  const echoed = await call({ id: 4, tool: "echo", args })
  assert.equal(echoed["ok"], true)
  const saved = await readFile(String(echoed["path"]))
  assert.equal(saved.length, echoed["bytes"])
  assert.deepEqual(JSON.parse(saved.toString()), echoed["result"], "even a small result can be analyzed without model transcription")
  assert.deepEqual(JSON.parse(JSON.parse(saved.toString()).content[0].text), args)
  assert.equal((await readFile(join(root, "calls.jsonl"), "utf8")).trim(), JSON.stringify({ name: "echo", args }))
  assert.equal((await call({ id: 5, tool: "error" }))["ok"], false)
  assert.equal((await call({ id: 6, tool: "echo" }))["ok"], true, "isError does not destroy the persistent session")
  const asked = await call({ id: 9, tool: "describe", args: { name: "echo" } })
  assert.equal(asked["ok"], false, "foreign tool names are literal; describing uses the explicit describe field")
  assert.equal((await call({ id: 10, tool: "describe", args: { name: "missing" } }))["ok"], false)
  await writeFile(join(root, "page.yml"), "- heading \"Dashboard\" [ref=e1]\n")
  await writeFile(join(root, "big.md"), "x".repeat(OUTPUT_BYTES))
  await writeFile(join(root, "shot.png"), Buffer.from([1, 2, 3]))
  const linked = await call({ id: 11, tool: "echo", args: { note: "See [Snapshot](./page.yml), [Big](./big.md), [Shot](./shot.png) and [Result](out/data.json), not [site](https://example.com/x)" } })
  assert.deepEqual(linked["artifacts"], [join(root, "page.yml"), join(root, "big.md"), join(root, "shot.png"), join(root, "out/data.json")], "relative links in a result resolve to absolute paths the model reads directly")
  const texts = linked["artifactText"] as Record<string, string>
  assert.equal(texts[join(root, "page.yml")], "- heading \"Dashboard\" [ref=e1]\n", "a linked text file within the bound rides the reply whole")
  assert.match(texts[join(root, "big.md")]!, new RegExp(`^x{12288}\\n… \\[the head: 12288 of ${OUTPUT_BYTES} bytes; read the file by path for the rest\\]$`), "an oversized text file rides by its head, marked with what is left")
  assert.deepEqual(Object.keys(texts).sort(), [join(root, "big.md"), join(root, "page.yml")].sort(), "binary and missing files stay paths")
  // The browser server writes what nobody named into a directory of its own under the workspace's .mcp, never into
  // the workspace root (phone tape 2026-09-19T22:54–23:11Z); it links such a file relative to the workspace, and the
  // client reaches it as it reaches any other.
  assert.equal(BROWSER_OUTPUT, ".mcp/browser")
  await mkdir(join(root, BROWSER_OUTPUT), { recursive: true })
  await writeFile(join(root, BROWSER_OUTPUT, "console-1.log"), "[log] ready\n")
  const kept = await call({ id: 12, tool: "echo", args: { note: `- [Console](${BROWSER_OUTPUT}/console-1.log)` } })
  assert.deepEqual(kept["artifacts"], [join(root, BROWSER_OUTPUT, "console-1.log")])
  assert.equal((kept["artifactText"] as Record<string, string>)[join(root, BROWSER_OUTPUT, "console-1.log")], "[log] ready\n")
})

test("a stale element reference is refused with the page as it stands, so the next call names a live one", async t => {
  const { call, root } = await fixture(t)
  const reply = await call({ id: "stale", tool: "browser_click", args: { target: "e99" } })
  assert.equal(reply["ok"], false, "the refusal stands when the page numbers no such element")
  assert.match(String(reply["pageNow"]), /\[ref=e70\]/, "the page's snapshot now rides the refusal")
  assert.match(String(reply["note"]), /pageNow is the page's snapshot now/)
  assert.deepEqual((await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).name), ["browser_click", "browser_snapshot"], "one snapshot follows the refusal, no more")
  const plain = await call({ id: "plain", tool: "error" })
  assert.equal(plain["pageNow"], undefined, "other refusals carry no page")
  // A reference spelled without its frame's prefix is read as the page numbers it, and the call is made with that.
  const renumbered = await call({ id: "bare", tool: "browser_click", args: { target: "e65", element: "Filters" } })
  assert.equal(renumbered["ok"], true)
  assert.match(String(renumbered["note"]), /target e65 named no element; the page numbers it f1e65/)
  const calls = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line))
  assert.deepEqual(calls.slice(-3).map(entry => [entry.name, entry.args?.target]), [["browser_click", "e65"], ["browser_snapshot", undefined], ["browser_click", "f1e65"]], "the refusal, the page, the call with the page's own spelling")
  // A reference whose frame prefix bears the wrong letter names the element the page numbers with the same numbers.
  const misspelled = await call({ id: "letter", tool: "browser_click", args: { target: "e1e65", element: "Filters" } })
  assert.equal(misspelled["ok"], true)
  assert.match(String(misspelled["note"]), /target e1e65 named no element; the page numbers it f1e65/)
  // The snapshot's own notation around a target is stripped before the call, and the reply says so.
  const noted = await call({ id: "notation", tool: "browser_click", args: { target: "ref=e3", element: "Filters" } })
  assert.equal(noted["ok"], true)
  assert.match(String(noted["note"]), /target ref=e3 read as e3/)
  // A stale reference inside a form's fields is repaired where it stands.
  const filled = await call({ id: "form", tool: "browser_fill_form", args: { fields: [{ element: "Attribute Code", target: "e78", type: "textbox", value: "color" }] } })
  assert.equal(filled["ok"], true)
  assert.match(String(filled["note"]), /target e78 named no element; the page numbers it f1e78/)
  const formCalls = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.name === "browser_fill_form")
  assert.deepEqual(formCalls.map(entry => entry.args.fields[0].target), ["e78", "f1e78"], "the form is filled again with the page's own spelling")
})

test("a browser reply carries what changed on the page, how many calls read it unchanged, and its snapshot compacted", async t => {
  const { call, root } = await fixture(t)
  const replyText = (reply: Record<string, Json>): string => (jsonObject(reply["result"], "result")["content"] as Json[]).map(part => String(jsonObject(part, "part")["text"])).join("\n")
  const opened = await call({ id: "nav", tool: "browser_navigate", args: { url: "http://shop.example/admin/orders" } })
  assert.equal(opened["ok"], true)
  assert.deepEqual(opened["page"], { url: "http://shop.example/admin/orders", title: "Orders", change: "the first page shown" })
  assert.deepEqual(opened["links"], [{ text: "Sales › Orders", href: "http://shop.example/admin/sales/order/" }, { text: "Reports", href: "http://shop.example/admin/reports/" }], "the first page of an origin carries the navigation's links, the menu's path with each")
  const shown = replyText(opened)
  assert.ok(!shown.includes("[cursor=pointer]") && !/- generic \[ref=e2\]:/.test(shown), "the snapshot rides without cursor hints or bare wrappers")
  assert.match(shown, /^- generic \[active\] \[ref=e1\]:\n  - heading "Orders" \[level=1\] \[ref=e4\]\n  - link "Filters" \[ref=e3\]:\n    - \/url: "#"\n```/m, "a wrapper's children take its place one level up; a wrapper with a state of its own stays")
  const clicked = await call({ id: "click", tool: "browser_click", args: { target: "e3" } })
  assert.deepEqual(clicked["page"], { url: "http://shop.example/admin/orders", title: "Orders", change: "the same URL, 1 line added, 0 removed", added: ["- generic [ref=e9]: 3 records found"] }, "the reply of an action says what the action changed, the added lines with their references")
  assert.equal(clicked["links"], undefined, "an origin's links are read once")
  const first = await call({ id: "read1", tool: "browser_snapshot" })
  assert.equal(jsonObject(first["page"], "page")["change"], "the same URL, 3 lines added, 0 removed")
  const second = await call({ id: "read2", tool: "browser_snapshot" })
  assert.deepEqual(second["page"], { url: "http://shop.example/admin/orders", title: "Orders", change: "unchanged: the page reads as the last reply showed it" })
  assert.equal(foldSnapshot("x"), "x")
  const third = await call({ id: "read3", tool: "browser_snapshot" })
  assert.equal(jsonObject(third["page"], "page")["readings"], "2 calls have read this page since it last showed a change, at call 3", "a page read again and again is counted where the model reads it")
  const evaluated = await call({ id: "eval", tool: "browser_evaluate", args: { function: "() => 42" } })
  assert.deepEqual(evaluated["page"], { readings: "3 calls have read this page since it last showed a change, at call 3" }, "a reading without a page counts against the page that stands")
  assert.equal((await call({ id: "plain", tool: "echo", args: { a: 1 } }))["page"], undefined, "a reply of another tool names no page")
  const typed = await call({ id: "type", tool: "browser_type", args: { target: "e3", text: "WT" } })
  assert.equal(typed["ok"], true)
  assert.equal(jsonObject(typed["page"], "page")["change"], "unchanged: the page reads as the last reply showed it", "an act the server answers without the page gets the page read by the client and what it changed")
  const calls = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).name)
  assert.deepEqual(calls.slice(-2), ["browser_type", "browser_snapshot"], "the client's own reading follows the act")
  const elsewhere = await call({ id: "other", tool: "browser_navigate", args: { url: "http://shop.example/other-origin" } })
  assert.ok(Array.isArray(elsewhere["links"]), "a new origin's links are read once more")
  // An act the server performed whose wait after it ran out stands: the reply says so and carries the page now.
  const performed = await call({ id: "done", tool: "browser_click", args: { target: "e77", element: "Create submission" } })
  assert.equal(performed["ok"], true, "the act was performed; the server's wait is not the act")
  assert.match(String(performed["note"]), /the act was performed and this reply is the page after it; the server's wait for what follows the act ran out after 5000 ms/)
  assert.equal(jsonObject(performed["page"], "page")["change"], "a new page", "the page after the act is read by the client and compared with the last one shown")
  assert.match(replyText(performed), /^### Page\n/, "the reply the model reads is the page after the act, not the server's timed-out wait")
  const after = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line).name)
  assert.deepEqual(after.slice(-2), ["browser_click", "browser_snapshot"], "the client's own reading follows the act")
})

test("a long table or list rides by its head and its count; the frame of the page stays whole", async t => {
  const { call, root } = await fixture(t)
  const grid = await call({ id: "grid", tool: "browser_navigate", args: { url: "http://shop.example/admin/grid" } })
  const text = (jsonObject(grid["result"], "result")["content"] as Json[]).map(part => String(jsonObject(part, "part")["text"])).join("\n")
  assert.match(text, /columnheader "ID" \[ref=g6\]/, "the header row stands whole")
  assert.match(text, /row "5 Order 5" \[ref=g14\]/, "the fifth row stands")
  assert.doesNotMatch(text, /row "6 Order 6"/, "the sixth row is folded")
  assert.match(text, /- … 7 more rows not shown; all 12 stand in this page's DOM: read them there with browser_evaluate, or narrow the table with the page's own filter/, "one line says how many more, where they stand and how to read them")
  assert.match(text, /option "Status 8" \[ref=g107\]/); assert.doesNotMatch(text, /option "Status 9"/)
  assert.match(text, /- … 22 more items not shown; all 30 stand in this page's DOM: read them there with browser_evaluate/)
  assert.match(text, /listbox "Status" \[ref=g90\]/, "the list itself and its reference stay")
  const small = foldSnapshot("- table [ref=t1]:\n  - rowgroup [ref=t2]:\n    - row \"a\" [ref=t3]\n    - row \"b\" [ref=t4]\n")
  assert.match(small, /row "b"/, "a short table is not folded")
  // A linked page file past the reply's bound folds whole before the bound is asked, so the grid rides whole and no head is cut.
  const rows = Array.from({ length: 3000 }, (_, i) => `      - row "${i} Order ${i}" [ref=h${i}]:\n        - cell "${i}" [ref=c${i}]`).join("\n")
  const page = `- generic [active] [ref=p1]:\n  - button "Filters" [ref=p2]\n  - table [ref=p3]:\n    - rowgroup [ref=p4]:\n      - row "ID" [ref=p5]:\n        - columnheader "ID" [ref=p6]\n    - rowgroup [ref=p7]:\n${rows}\n  - generic [ref=p9]: 3000 records found\n`
  assert.ok(Buffer.byteLength(page) > OUTPUT_BYTES, "the page on disk is past the bound")
  await writeFile(join(root, "page-grid.yml"), page)
  const linked = await call({ id: "linked", tool: "echo", args: { note: "See [Snapshot](./page-grid.yml)" } })
  const shown = (linked["artifactText"] as Record<string, string>)[join(root, "page-grid.yml")]!
  assert.doesNotMatch(shown, /\[the head:/, "no head is cut when the folded page fits")
  assert.match(shown, /- … 2995 more rows not shown; all 3000 stand in this page's DOM/)
  assert.match(shown, /3000 records found/, "what stands after the table stays in view")
  assert.match(shown, /button "Filters" \[ref=p2\]/)
})

test("the client's page reader takes many pages with one function in one call and comes back", async t => {
  const { call, root } = await fixture(t)
  await call({ id: "home", tool: "browser_navigate", args: { url: "http://shop.example/admin/orders" } })
  const before = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").length
  const read = await call({ id: "read", tool: READ_PAGES, args: { urls: ["http://shop.example/a", "http://shop.example/b"], function: "() => 42" } })
  assert.equal(read["ok"], true)
  const value = JSON.parse(String((jsonObject(read["result"], "result")["content"] as Json[]).map(part => jsonObject(part, "part")["text"])[0]))
  assert.deepEqual(value, { pages: [{ url: "http://shop.example/a", value: 42 }, { url: "http://shop.example/b", value: 42 }], returnedTo: "http://shop.example/admin/orders" })
  const calls = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").slice(before).map(line => JSON.parse(line))
  assert.deepEqual(calls.map(entry => entry.name), ["browser_navigate", "browser_evaluate", "browser_navigate", "browser_evaluate", "browser_navigate"], "each page: a navigation and the function; then the way back")
  assert.equal(calls[4].args.url, "http://shop.example/admin/orders")
  assert.deepEqual(read["page"], { url: "http://shop.example/admin/orders", title: "Orders", change: "unchanged: the page reads as the last reply showed it" }, "the page after the call is the one it began on")
  const thrown = await call({ id: "thrown", tool: READ_PAGES, args: { urls: ["http://shop.example/c"], function: "() => { throw new Error('x') }", return: false } })
  const failed = JSON.parse(String((jsonObject(thrown["result"], "result")["content"] as Json[]).map(part => jsonObject(part, "part")["text"])[0]))
  assert.match(String(failed.pages[0].error), /thrown on the page/, "a page's own failure is its entry, not the call's")
  assert.equal(failed.returnedTo, undefined, "return:false stays on the last page")
  const short = await call({ id: "short", tool: READ_PAGES, args: { urls: ["http://shop.example/d", "http://shop.example/e"], function: "() => 1" }, timeoutMs: 1000 })
  const left = JSON.parse(String((jsonObject(short["result"], "result")["content"] as Json[]).map(part => jsonObject(part, "part")["text"])[0]))
  assert.deepEqual(left.unreached, ["http://shop.example/d", "http://shop.example/e"], "pages the call's time does not reach are named, not silently dropped")
  assert.equal((await call({ id: "bad", tool: READ_PAGES, args: { urls: [], function: "() => 1" } }))["ok"], false)
  const described = await call({ id: "describe", describe: READ_PAGES })
  assert.match(String(jsonObject(described["result"], "description")["description"]), /many pages with one function/)
})

/** The machine's own page as browser open admits it behind a relay, and the driver its receipt hands the server. */
const ownPage = async () => {
  let token = 0
  const browsers = new Browsers({ door: "http://relay.internal:9/machine/0f0e", relayed: true, limit: 4, clock: () => 0, token: () => `token-${++token}`, later: () => () => {} })
  const memory = volatileMemory()
  const argument = appendValue(memory, { action: "open", url: "/workspace/shop/index.html", title: "Shop" })
  const opening = browsers.execute(memory, { request: argument, tool: argument, argument, slot: 0 })
  browsers.find(browsers.list()[0]!.host.split("/")[2]!, "host")!.host({ send: () => {}, close: () => {} }, "glass")
  return jsonObject(decodeJson(memory.get(await opening)!.data()), "open receipt")
}

test("a page of this machine's own is one address for every browser gesture: navigate and the page reader open it where browser open does", async t => {
  const opened = await ownPage()
  const page = String(opened["url"])
  assert.match(page, /^http:\/\/relay\.internal:9\/machine\/0f0e\/browser\/token-\d+\/own\/workspace\/shop\/index\.html$/)
  const { root, call } = await fixture(t, ["--cdp-endpoint", String(opened["driver"]), "--output-dir", ".mcp/browser"])
  const navigated = await call({ id: "path", tool: "browser_navigate", args: { url: "/workspace/shop/index.html" } })
  assert.equal(navigated["ok"], true)
  assert.match(String(navigated["note"]), /url \/workspace\/shop\/index\.html read as this machine's own page/, "the reply states what it read")
  const file = await call({ id: "file", tool: "browser_navigate", args: { url: "file:///workspace/shop/index.html" } })
  assert.match(String(file["note"]), /url file:\/\/\/workspace\/shop\/index\.html read as this machine's own page \/workspace\/shop\/index\.html/)
  assert.equal((await call({ id: "web", tool: "browser_navigate", args: { url: "https://example.com/docs" } }))["ok"], true)
  const read = await call({ id: "pages", tool: READ_PAGES, args: { urls: ["/workspace/shop/about.html"], function: "() => 1", return: false } })
  assert.equal(read["ok"], true)
  const navigations = (await readFile(join(root, "calls.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.name === "browser_navigate").map(entry => entry.args.url)
  assert.deepEqual(navigations, [page, page, "https://example.com/docs", page.replace("index.html", "about.html")], "the path and the workspace's file URL open the page browser open opened; the web stands as it is")
  // A server that drives no browser of the machine's has no road to its pages: the refusal names the one that does.
  const plain = await fixture(t)
  const refused = await plain.call({ id: "own", tool: "browser_navigate", args: { url: "/workspace/shop/index.html" } })
  assert.equal(refused["ok"], false)
  assert.equal(refused["indeterminate"], undefined, "nothing was dispatched")
  assert.match(String(refused["error"]), /this server drives no browser of the machine's: open the page with browser \{action:"open",url:"\/workspace\/shop\/index\.html"\}/)
})

test("the machine's page has one close: a server that drives it offers no browser_close of its own", async t => {
  const opened = await ownPage()
  const { ready, call } = await fixture(t, ["--cdp-endpoint", String(opened["driver"])])
  assert.ok(!(ready["tools"] as Json[]).includes("browser_close"), "the session's close is browser {action:\"close\"}")
  assert.equal((await call({ id: "close", tool: "browser_close", args: {} }))["ok"], false)
  const catalog = jsonObject((await call({ id: "catalog", catalog: true }))["result"], "catalog")
  assert.ok(!(catalog["tools"] as Json[]).some(tool => jsonObject(tool, "tool")["name"] === "browser_close"), "the machine binds no second close")
  const plain = await fixture(t)
  assert.ok((plain.ready["tools"] as Json[]).includes("browser_close"), "a server driving a browser of its own keeps its close")
})

test("MCP images and oversized results become complete ordinary files", async t => {
  const { call } = await fixture(t)
  const image = jsonObject((await call({ id: "image", tool: "image" }))["result"], "result")
  const part = jsonObject((image["content"] as Json[])[0], "image")
  assert.equal(part["data"], undefined)
  assert.deepEqual(await readFile(String(part["path"])), Buffer.from([1, 2, 3]))
  const carried = await call({ id: "carried", tool: "image" })
  assert.deepEqual(carried["media"], [{ path: jsonObject((jsonObject(carried["result"], "result")["content"] as Json[])[0], "image")["path"], mimeType: "image/png", data: "AQID" }], "a picture rides to the machine beside the reply, never inside the reply's words")
  const large = await call({ id: "large", tool: "large" })
  assert.ok(Buffer.byteLength(JSON.stringify(large)) < OUTPUT_BYTES, "past the bound the reply carries a preview and the path, never the result")
  assert.match(String(jsonObject(large["result"], "preview")["note"]), /Preview only/)
  const saved = await readFile(String(large["path"]), "utf8")
  assert.equal(saved, JSON.stringify({ content: [{ type: "text", text: "x".repeat(300000) }] }))
})

test("MCP bounds nested receipt output before Computer has to hide the saved-file path", async t => {
  const { call } = await fixture(t)
  // Quote-heavy rows just under the inline bound: escaped once more on the receipt's road, the reply still rests inline.
  const rows = (length: number) => ({ rows: Array.from({ length }, (_, index) => ({ index, text: '中文\n"quoted"  '.repeat(12) })) })
  let args = rows(1)
  for (let length = 1; Buffer.byteLength(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(rows(length + 1)) }] })) <= OUTPUT_BYTES; length++) args = rows(length + 1)
  const reply = await call({ id: "dataset", tool: "echo", args })
  assert.equal(reply["ok"], true)
  assert.ok(Number(reply["bytes"]) > OUTPUT_BYTES * 0.9 && Number(reply["bytes"]) <= OUTPUT_BYTES, `near the bound: ${reply["bytes"]}`)
  assert.equal(jsonObject(reply["result"], "result")["note"], undefined, "within the bound the whole result is inline")
  assert.ok(Buffer.byteLength(JSON.stringify({ events: [{ stdout: JSON.stringify(reply) }] })) < INLINE_BYTES, "the receipt's stdout stays within the receipt's inline bound")
  const result = JSON.parse(await readFile(String(reply["path"]), "utf8"))
  assert.deepEqual(JSON.parse(result.content[0].text), args)
})

test("an unanswered MCP dispatch is indeterminate and ends the session before another effect", async t => {
  const { call, client, root } = await fixture(t)
  const timedOut = await call({ id: 1, tool: "slow", timeoutMs: 100 })
  assert.equal(timedOut["ok"], false)
  assert.equal(timedOut["indeterminate"], true)
  assert.equal(client.ended, true)
  const refused = await call({ id: 2, tool: "echo" })
  assert.equal(refused["ok"], false)
  assert.equal(refused["indeterminate"], undefined, "no second dispatch occurs on a lost session")
  await client.close()
  assert.equal((await readFile(join(root, "calls.jsonl"), "utf8")).trim(), JSON.stringify({ name: "slow", args: {} }))
})

test("MCP server death settles a pending call without hiding uncertainty", async t => {
  const { call, client } = await fixture(t)
  const result = await call({ id: 1, tool: "die" })
  assert.equal(result["indeterminate"], true)
  assert.equal(client.ended, true)
})

test("stdio framing preserves split UTF-8 and rejects unterminated or oversized lines", async () => {
  const text = Buffer.from('你好\nnext\n')
  const read = async (chunks: Buffer[], limit: number) => {
    const result: string[] = []
    for await (const line of lines((async function* () { yield* chunks })(), limit)) result.push(line)
    return result
  }
  assert.deepEqual(await read([text.subarray(0, 1), text.subarray(1)], 8), ["你好", "next"])
  await assert.rejects(read([Buffer.from("abcdef")], 5), /exceeds/)
  await assert.rejects(read([Buffer.from("abc")], 5), /newline/)
})

test("Computer spawn and stdin drive MCP without adding a machine operation", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-mcp-computer-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const computer = new HostComputer({ root, isolated: process.platform === "linux", environment: {
    PATH: process.env["PATH"], HOME: root, SystemRoot: process.env["SystemRoot"],
    BERRY_NODE: process.execPath,
    BERRY_MCP_CLIENT: join(import.meta.dirname, "../seed/mcp/client.ts"),
    BERRY_MCP_SERVER: join(import.meta.dirname, "fixtures/mcp-server.mjs"),
  } })
  const command = process.platform === "win32"
    ? '& $env:BERRY_NODE $env:BERRY_MCP_CLIENT $env:BERRY_NODE $env:BERRY_MCP_SERVER'
    : '"$BERRY_NODE" "$BERRY_MCP_CLIENT" "$BERRY_NODE" "$BERRY_MCP_SERVER"'
  const processHandle = await computer.spawn({ request: "mcp-atoms", command }, AbortSignal.timeout(15_000))
  t.after(() => processHandle.stop())
  await processHandle.write(Buffer.from('{"id":1,"tool":"echo","args":{"value":42}}\n{"id":2,"tool":"image"}\n'))
  await processHandle.close()
  let stdout = "", stderr = "", exit: number | null = null
  for await (const event of processHandle.events()) {
    if (event.kind === "stdout") stdout += Buffer.from(event.bytes).toString("utf8")
    if (event.kind === "stderr") stderr += Buffer.from(event.bytes).toString("utf8")
    if (event.kind === "exit") exit = event.code
  }
  assert.equal(exit, 0, stderr)
  const replies = stdout.trim().split("\n").map(line => jsonObject(parseJson(line), "MCP stdout"))
  assert.equal(replies[0]?.["ready"], true)
  assert.deepEqual(replies.slice(1).map(value => [value["id"], value["ok"]]), [[1, true], [2, true]])
  assert.match(await readFile(join(root, "calls.jsonl"), "utf8"), /"value":42/)
})
