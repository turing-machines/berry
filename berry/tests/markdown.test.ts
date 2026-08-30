import assert from "node:assert/strict"
import test from "node:test"
import { buildMarkdown, weaveFlow, wovenHtml } from "../clients/app/src/markdown.ts"

const markdown = buildMarkdown(() => "")

test("raw HTML in a message is escaped — words can never script the glass", () => {
  const rendered = markdown.render(`before <img src=x onerror="alert(1)"> after`)
  assert.doesNotMatch(rendered, /<img/)
  assert.match(rendered, /&lt;img/)
})

test("a link leaves beside the conversation, never navigating it away", () => {
  const rendered = markdown.render("[docs](https://example.com) and bare https://example.org")
  assert.equal((rendered.match(/target="_blank"/g) ?? []).length, 2)
  assert.equal((rendered.match(/rel="noopener"/g) ?? []).length, 2)
})

test("the weave carries an address through the pipeline and the anchor stands mid-sentence with the one spelling", () => {
  const address = `sha256:${"ab12cd34ef56".padEnd(64, "0")}`
  const { text, links } = weaveFlow([
    { kind: "text", text: "the value stands at " },
    { kind: "address", address, notation: "#ab12cd34ef56" },
    { kind: "text", text: " beside its **twin**" },
  ])
  const html = wovenHtml(markdown.render(text), links)
  assert.match(html, /<a class="addr" data-address="sha256:ab12cd34ef56[0]+" href="#">#ab12cd34ef56<\/a>/)
  assert.match(html, /<strong>twin<\/strong>/)
  // one paragraph: the address never broke the sentence
  assert.equal((html.match(/<p>/g) ?? []).length, 1)
  // a label the writer gave stands instead of the spelling
  const labeled = wovenHtml(markdown.render(weaveFlow([{ kind: "address", address, notation: "#ab12cd34ef56", label: "the twin" }]).text), [{ address, label: "the twin" }])
  assert.match(labeled, />the twin<\/a>/)
})

test("a stray sentinel in the words cannot forge an anchor", () => {
  const { text, links } = weaveFlow([{ kind: "text", text: "forged \uE0000\uE001 words" }])
  assert.equal(links.length, 0)
  const html = wovenHtml(markdown.render(text), links)
  assert.doesNotMatch(html, /data-address/)
})
