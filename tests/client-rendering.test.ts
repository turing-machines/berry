import {test} from 'node:test'
import assert from 'node:assert/strict'
import {codeLines, diffLines, diffPreview, displayCode, prosePreview} from '../clients/app/src/rendering.ts'
import {parseProse, type ProseNode} from '../clients/app/src/markdown.ts'
import {presentationAnswer, presentationCode} from './fixtures/consumer-presentation.ts'

test('line diffs reconstruct both exact sources, including endings, empty files and bounded replacements', () => {
  const examples: readonly [string | null, string][] = [[null, 'new\n'], ['', ''], ['a\nb\nc\n', 'a\nx\nc\n'], ['a\r\n🍓\r\n', 'a\n🍓\n'], ['a\n', 'a'], ['remove\n', ''], ['same', 'same'], ['\n'.repeat(1000), 'x\n'.repeat(1000)]]
  for (const [before, after] of examples) {
    const rows = diffLines(before, after)
    assert.equal(rows.filter(row => row.kind !== 'added').map(row => row.text).join(''), before ?? '')
    assert.equal(rows.filter(row => row.kind !== 'removed').map(row => row.text).join(''), after)
    assert.deepEqual(rows.flatMap(row => row.old === undefined ? [] : [row.old]), Array.from({length: rows.filter(row => row.old !== undefined).length}, (_, i) => i + 1))
    assert.deepEqual(rows.flatMap(row => row.next === undefined ? [] : [row.next]), Array.from({length: rows.filter(row => row.next !== undefined).length}, (_, i) => i + 1))
  }
})

test('diff preview keeps changes and nearby context; disclosure accounts for omitted rows', () => {
  const before = Array.from({length: 80}, (_, i) => `line ${i}\n`).join(''), after = before.replace('line 40\n', 'changed\n')
  const rows = diffLines(before, after), preview = diffPreview(rows)
  assert.deepEqual(preview.filter(row => typeof row !== 'number' && row.kind !== 'context'), rows.filter(row => row.kind !== 'context'))
  assert.equal(preview.reduce<number>((sum, row) => sum + (typeof row === 'number' ? row : 1), 0), rows.length)
  assert.ok(preview.length < 15)
})

test('long prose preview bounds narrative while preserving fenced source and original tree', () => {
  const tree = parseProse(presentationAnswer), original = JSON.stringify(tree), preview = prosePreview(tree)
  const all = (nodes: readonly ProseNode[]): ProseNode[] => nodes.flatMap(node => [node, ...all(node.children)])
  assert.equal(preview.folded, true)
  assert.equal(all(preview.nodes).find(node => node.type === 'fence')?.content, presentationCode)
  assert.ok(!JSON.stringify(preview.nodes).includes('Final retained paragraph.'))
  assert.equal(JSON.stringify(tree), original)
  assert.equal(prosePreview(parseProse('Short answer.')).folded, false)
  assert.equal(prosePreview(parseProse('```js\n' + presentationCode + '```')).folded, false)
  assert.equal(prosePreview(parseProse('# Diagrams\n\n' + '```mermaid\nflowchart TD\n  A --> B\n```\n\n'.repeat(5))).folded, false)
  assert.ok(JSON.stringify(prosePreview(parseProse('x'.repeat(300000))).nodes).length < 4000)
})

test('terminal decoration is passive display; line counting treats a final newline as an ending', () => {
  assert.deepEqual(codeLines('a\r\nb\r\n'), ['a', 'b'])
  assert.equal(displayCode('\x1b[31mred\x1b[0m\x1b]0;title\x07\x00'), 'red')
})
