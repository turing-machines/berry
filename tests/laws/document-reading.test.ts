import { test } from "node:test"
import assert from "node:assert/strict"
import { renderMarkdown } from "../../adapters/markdown/render.ts"

/** §12.2: the frame door's DOCUMENT reading at its adapter seat — the
 * door consumes `renderMarkdown` through composition (§17.1), so these
 * witnesses pin the contract the face relies on. One vendor with the
 * glass's prose factory; the laws are the same on both sides of the
 * process boundary. */

test("§12.2 the document reading renders the shapes models actually write — headings, lists, fences, tables", () => {
  const html = renderMarkdown("# Title\n\n- a\n- b\n  - nested\n\n1. first\n\n```js\nconst x = 1\n```\n\n| k | v |\n| - | - |\n| a | 1 |\n")
  assert.ok(html.includes("<h1>Title</h1>"))
  assert.ok(html.includes("<li>a</li>"))
  assert.ok(html.includes("nested"))
  assert.ok(html.includes("<ol>"))
  assert.ok(html.includes('language-js'))
  assert.ok(html.includes("const x = 1"))
  assert.ok(html.includes("<table>"))
  assert.ok(html.includes("<td>1</td>"))
})

test("§12.2 THE DOCUMENT FACE EXECUTES NOTHING — raw html escapes to text, a dangerous protocol never becomes an href, a link leaves beside", () => {
  const html = renderMarkdown('before\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1))\n\n[door](http://127.0.0.1:8234/heads)')
  assert.ok(!html.includes("<script>")) // no live tag survives the reading
  assert.ok(!html.includes("<img"))
  assert.ok(html.includes("&lt;script&gt;")) // the words stay visible as text
  assert.ok(!html.includes('href="javascript:')) // the protocol never reaches an href
  assert.ok(html.includes('target="_blank"') && html.includes('rel="noopener"')) // a link leaves beside the document
})

test("§12.2 the reading is TOTAL — degenerate input renders, never throws", () => {
  assert.equal(renderMarkdown(""), "")
  assert.ok(renderMarkdown("```\nopen fence, no close").includes("open fence"))
  assert.ok(renderMarkdown("| lone | pipe line").includes("pipe"))
  assert.ok(renderMarkdown("plain words").includes("<p>plain words</p>"))
})
