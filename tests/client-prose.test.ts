import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseProse, proseLink, type ProseNode} from '../clients/app/src/markdown.ts'
import {diagramDocument, diagramLimit} from '../clients/app/src/diagram.ts'

const all = (nodes: readonly ProseNode[]): ProseNode[] => nodes.flatMap(node => [node, ...all(node.children)])
test('prose retains code and tables while HTML, unsafe URLs and unknown fences stay inert', () => {
  const code = 'const value = "<script>"\n'
  const nodes = all(parseProse(`# Heading\n\n- **First**\n- Second\n\n\`\`\`js\n${code}\`\`\`\n\n| Name | Value |\n| --- | ---: |\n| A | 7 |\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))\n\n\`\`\`unknown\nplain\n\`\`\``))
  for (const type of ['heading', 'bullet_list', 'strong', 'table', 'th', 'td']) assert.ok(nodes.some(node => node.type === type), type)
  assert.equal(nodes.find(node => node.type === 'fence')!.content, code)
  assert.ok(!nodes.some(node => node.type.startsWith('html')))
  assert.ok(nodes.some(node => node.type === 'text' && node.content.includes('<script>')))
  assert.ok(!nodes.some(node => node.type === 'link'))
  for (const link of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'https://user:password@example.test']) assert.equal(proseLink(link), undefined)
  assert.equal(proseLink('https://example.test/path'), 'https://example.test/path')
  assert.equal(proseLink('mailto:hello@example.test'), 'mailto:hello@example.test')
})

test('partial fences and oversized prose preserve the original text', () => {
  assert.equal(all(parseProse('```js\nconst a =')).find(node => node.type === 'fence')!.content, 'const a =')
  const text = 'plain '.repeat(50000)
  const nodes = parseProse(text)
  assert.equal(nodes.length, 1); assert.equal(nodes[0]!.content, text)
})

test('Mermaid previews wait for a closing fence without rewriting the source', () => {
  const source = 'flowchart LR\n  A[Incoming message] --> B[Human review]\n'
  for (const marker of ['```', '~~~~']) {
    const open = all(parseProse(marker + 'mermaid\n' + source)).find(node => node.type === 'fence')!
    assert.equal(open.closed, false)
    const closed = all(parseProse(marker + 'mermaid\n' + source + marker)).find(node => node.type === 'fence')!
    assert.equal(closed.closed, true)
    assert.equal(closed.content, source)
  }
  assert.equal(all(parseProse('> ```mermaid\n> flowchart LR\n> A-->B\n> ```')).find(node => node.type === 'fence')!.closed, true)
})

test('diagram documents contain original inert input and deny external resources', async () => {
  const color = {surface: '#ffffff', ink: '#222222', secondary: '#555555', muted: '#666666', ground: '#f2f4f7', border: '#dddddd', accent: '#1763d8', accentSoft: '#e8f0fe', panel: '#f7f8fa'}
  const source = 'flowchart TD\n A["</script><script>window.bad=true</script>"] --> B'
  const html = diagramDocument(source, false, 'controlled-channel', color, {url: 'https://example.test/diagram.js'})
  const input = html.match(/<script id="input" type="application\/json">(.*?)<\/script>/s)![1]!
  assert.deepEqual(JSON.parse(input), {source, dark: false, channel: 'controlled-channel', color})
  assert.ok(!input.includes('<'))
  assert.ok(html.includes("default-src 'none'"))
  assert.ok(html.includes("form-action 'none'"))
  assert.ok(html.includes('src="https://example.test/diagram.js"'))
  // The diagram scrolls with the host's bars in the host's colors.
  assert.ok(html.includes('--berry-scrollbar-thumb:#666666') && html.includes('::-webkit-scrollbar-thumb{'))
  assert.throws(() => diagramDocument('x'.repeat(diagramLimit + 1), false, 'large', color, {code: ''}), /too large/)
})
