import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {uiContext} from '../server/ui-client.ts'
import {scrollbars} from '../utils/html.ts'

// The context script runs in every UI document; here it runs against the few
// document facilities it touches, so its effects can be read back.
function documentWith() {
  const properties = new Map<string, string>(), styles: {textContent: string}[] = []
  let receive: ((event: unknown) => void) | undefined
  const root = {style: {setProperty: (name: string, value: string) => properties.set(name, value), colorScheme: ''}, classList: {toggle() {}}, dataset: {} as Record<string, string>}
  const parent = {postMessage() {}}
  runInNewContext(uiContext, {
    parent, requestAnimationFrame() {}, getComputedStyle: () => ({marginTop: '0', marginBottom: '0'}),
    ResizeObserver: class {observe() {}},
    addEventListener: (_type: string, listener: (event: unknown) => void) => {receive = listener},
    document: {readyState: 'complete', documentElement: root, body: {getBoundingClientRect: () => ({height: 0})},
      createElement: () => ({textContent: ''}), head: {prepend: (node: {textContent: string}) => styles.push(node)}},
  })
  return {properties, styles, root, send: (appearance: unknown, opened?: unknown) => receive?.({source: parent, data: {protocol: 'berry.ui.context/1', appearance, opened}})}
}

test('every UI document scrolls with the host bars in the host style', () => {
  const page = documentWith()
  assert.deepEqual(page.styles.map(style => style.textContent), [scrollbars], 'The shared bars arrive before any appearance')
  page.send({scheme: 'dark', inline: true, radius: 0.5, colors: {'scrollbar-thumb': '#8e8e96', 'scrollbar-track': '#09090b', 'scrollbar-hover': '#a1a1aa'},
    font: {sans: 'Inter, system-ui', weight: {normal: '400', semibold: '500', bold: 'x'}}})
  assert.equal(page.properties.get('--berry-scrollbar-thumb'), '#8e8e96')
  assert.equal(page.properties.get('--berry-scrollbar-hover'), '#a1a1aa')
  assert.equal(page.properties.get('--berry-scrollbar-radius'), '4px')
  assert.equal(page.properties.get('--berry-font-sans'), 'Inter, system-ui')
  assert.equal(page.properties.get('--berry-font-weight-semibold'), '500')
  assert.equal(page.properties.has('--berry-font-weight-bold'), false, 'A weight that is not one is ignored')
})

test('a document ignores host style values that are not plain values', () => {
  const page = documentWith()
  page.send({scheme: 'light', inline: false, radius: 9, colors: {'scrollbar-thumb': 'red;}body{display:none'}, font: {sans: 'x;}body{display:none'}})
  assert.equal(page.properties.has('--berry-scrollbar-thumb'), false)
  assert.equal(page.properties.has('--berry-radius'), false)
  assert.equal(page.properties.has('--berry-font-sans'), false)
})

test('a document learns which referenced work is open beside its conversation, and only as plain references', () => {
  const page = documentWith(), appearance = {scheme: 'light', inline: true}
  page.send(appearance, [{kind: 'instance', id: 'thread-1', extra: 'dropped'}, {kind: 'execution', id: 'run:2'}])
  assert.deepEqual(JSON.parse(page.root.dataset.opened!), [{kind: 'instance', id: 'thread-1'}, {kind: 'execution', id: 'run:2'}])
  page.send(appearance, [])
  assert.deepEqual(JSON.parse(page.root.dataset.opened!), [], 'Closing the pane clears the mark')
  page.send(appearance, [{kind: 'file', id: 'x'}])
  page.send(appearance, [{kind: 'instance', id: '"><script>'}])
  page.send(appearance, 'thread-1')
  assert.deepEqual(JSON.parse(page.root.dataset.opened!), [], 'Anything but references is ignored')
})
