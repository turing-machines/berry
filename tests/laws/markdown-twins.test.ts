import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { renderMarkdown } from "../../adapters/markdown/render.ts"
import { buildMarkdown } from "../../clients/glass/src/markdown.ts"
import { LIGHT, DARK } from "../../clients/packages/ui/palette.ts"

/**
 * ONE vendor, one grammar (§12.2/§17.1): the document face's renderer
 * (adapters/markdown/render.ts) and the glass's prose factory
 * (clients/glass/src/markdown.ts) are two instances forced by the process wall —
 * this witness is what makes "never two grammars" a fact instead of a
 * comment. A no-op colorer makes the factory's fence path identical to
 * the adapter's default, so the corpus must render byte-identical.
 */
const corpus = [
  "# Heading\n\nplain **prose** with `inline code`.",
  // raw HTML is ESCAPED — words can never script a surface
  '<script>alert("owned")</script>\n\n<img src=x onerror=alert(1)>',
  // a dangerous protocol never becomes an href
  "[evil](javascript:alert(1))",
  // a link leaves BESIDE the document — target and rel ride every anchor
  "[docs](https://example.com) and bare https://example.org too",
  "> quoted\n\n| a | b |\n| - | - |\n| 1 | 2 |",
  "```js\nconst x = 1\n```\n\n```\nbare fence\n```",
]

test("§12.2 the two markdown instances render one grammar — byte-identical over the shared corpus", () => {
  const glass = buildMarkdown(() => "")
  for (const text of corpus) {
    assert.equal(renderMarkdown(text), glass.render(text), `diverged on: ${text.slice(0, 40)}`)
  }
})

test("§12.2 both readers hold the shared laws: escape, no javascript: href, links leave beside", () => {
  for (const render of [renderMarkdown, (text: string) => buildMarkdown(() => "").render(text)]) {
    const scripted = render('<script>alert("owned")</script>')
    assert.ok(!scripted.includes("<script>"), "raw HTML is escaped")
    const evil = render("[evil](javascript:alert(1))")
    assert.ok(!evil.includes('href="javascript:'), "a dangerous protocol never becomes an href")
    const link = render("[docs](https://example.com)")
    assert.ok(link.includes('target="_blank"') && link.includes('rel="noopener"'), "a link leaves beside")
  }
})

test("§12.2 the document face's palette restates the glass's — every hex pinned to clients/packages/ui/palette.ts", async () => {
  const source = await readFile(new URL("../../server/display/face.ts", import.meta.url), "utf8")
  const light = { ink: LIGHT.ink, muted: LIGHT.inkMuted, line: LIGHT.border, panel: LIGHT.panel, accent: LIGHT.accent, bg: LIGHT.surface }
  const dark = { ink: DARK.ink, muted: DARK.inkMuted, line: DARK.border, panel: DARK.panel, accent: DARK.accent, bg: DARK.surface }
  for (const [token, value] of Object.entries(light)) {
    assert.ok(source.includes(`--${token}:${value}`), `face light --${token} = palette ${value}`)
  }
  for (const [token, value] of Object.entries(dark)) {
    assert.ok(source.includes(`--${token}:${value}`), `face dark --${token} = palette ${value}`)
  }
})
