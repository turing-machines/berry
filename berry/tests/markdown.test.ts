import assert from "node:assert/strict"
import test from "node:test"
import { buildMarkdown, externalHttp, weaveFlow, wovenHtml } from "../clients/app/src/markdown.ts"

const markdown = buildMarkdown(() => "")

test("raw HTML in a message is escaped — words can never script the glass", () => {
  const rendered = markdown.render(`before <img src=x onerror="alert(1)"> after`)
  assert.doesNotMatch(rendered, /<img/)
  assert.match(rendered, /&lt;img/)
})

test("only an absolute web link leaves beside the conversation", () => {
  const rendered = markdown.render("[docs](https://example.com) and bare https://example.org")
  assert.equal((rendered.match(/target="_blank"/g) ?? []).length, 2)
  assert.equal((rendered.match(/rel="noopener"/g) ?? []).length, 2)
  assert.equal(externalHttp("https://example.com/a"), true)
  assert.equal(externalHttp("http://127.0.0.1:7317/"), true)
})

test("an unresolved local or foreign-scheme destination is inert prose, never an OS launch", () => {
  const rendered = markdown.render([
    "[artifact](dashboard.py)",
    "[app](berry://app/dashboard.py)",
    "[file](file:///workspace/dashboard.py)",
    "[store](ms-windows-store://pdp/)",
  ].join(" "))
  assert.match(rendered, /class="unresolved-link"/)
  assert.doesNotMatch(rendered, /href=/)
  assert.doesNotMatch(rendered, /target=/)
  assert.equal(externalHttp("dashboard.py"), false)
  assert.equal(externalHttp("berry://app/dashboard.py"), false)
  assert.equal(externalHttp("file:///workspace/dashboard.py"), false)
  assert.equal(externalHttp("ms-windows-store://pdp/"), false)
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

test("an image form the record did not draw reads as the words the model wrote, never as an <img> the browser fetches and fails", () => {
  const rendered = markdown.render("shot: ![YouTube](.browser/shot-2.png) and ![](chart.png) and ![remote](https://example.com/a.png)")
  assert.doesNotMatch(rendered, /<img/)
  assert.doesNotMatch(rendered, /src=/)
  assert.match(rendered, /shot: YouTube and chart\.png and remote/)
})
