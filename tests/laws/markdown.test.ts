import { test } from "node:test"
import assert from "node:assert/strict"
import { buildMarkdown, CODE_THEME_CSS, DOC_CSS } from "../../clients/glass/src/markdown.ts"

/** The one markdown pipeline: every prose surface draws through the
 * factory's one instance (prose.ts binds it to highlight.js), so the
 * laws witness once against the factory — a model's words can never
 * script the glass, a link leaves beside the conversation, a fence
 * routes through the colorer. */

const markdown = buildMarkdown((source, language) => (language === "js" ? `<span class="colored">${source.trim()}</span>` : ""))

test("prose renders and raw HTML is ESCAPED — words can never script the glass", () => {
  const html = markdown.render("# Title\n\nSome **bold** words.\n\n<script>alert(1)</script>")
  assert.ok(html.includes("<h1>Title</h1>"))
  assert.ok(html.includes("<strong>bold</strong>"))
  assert.ok(!html.includes("<script>"))
  assert.ok(html.includes("&lt;script&gt;"))
})

test("a fence routes through the injected colorer; an uncolored fence stays escaped code — and a throwing colorer never kills the words", () => {
  const colored = markdown.render('```js\nconst answer = "yes"\n```')
  assert.ok(colored.includes('<span class="colored">')) // the colorer's markup lands unescaped
  const plain = markdown.render('```card\n{"card": "choice"}\n```')
  assert.ok(plain.includes('language-card')) // a fence nobody colors is still a code block
  assert.ok(plain.includes("&quot;card&quot;")) // its body escaped, never trusted
  const explosive = buildMarkdown(() => {
    throw new Error("colorer died")
  })
  assert.ok(explosive.render("```js\nstill here\n```").includes("still here"))
})

test("a link leaves BESIDE the conversation — target _blank with noopener, and bare urls linkify", () => {
  const linked = markdown.render("see [the door](http://127.0.0.1:8234/heads)")
  assert.ok(linked.includes('target="_blank"'))
  assert.ok(linked.includes('rel="noopener"'))
  const bare = markdown.render("read http://127.0.0.1:8234/heads now")
  assert.ok(bare.includes('<a href="http://127.0.0.1:8234/heads"'))
  assert.ok(bare.includes('target="_blank"'))
})

test("the stylesheet scopes under .doc and the chat fit trims the bubble's edges", () => {
  assert.ok(DOC_CSS.includes(".doc {"))
  assert.ok(DOC_CSS.includes(".doc.chat > :first-child { margin-top: 0; }"))
  assert.ok(DOC_CSS.includes(".doc.chat > :last-child { margin-bottom: 0; }"))
  // the dark code palette rides the same three-state resolution as the tokens
  assert.ok(CODE_THEME_CSS.includes(':root[data-theme="dark"]'))
  assert.ok(CODE_THEME_CSS.includes(':root:not([data-theme="light"])'))
})
