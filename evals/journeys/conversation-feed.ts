import assert from 'node:assert/strict'
import type {HistoryPage} from '../../server/protocol.ts'
import {isObject} from '../../utils/object.ts'

// The browser and packaged desktop pin different Playwright versions. Require
// only the shared operations used by this journey, not either entire Page API.
type FeedLocator = {
  evaluate<R>(fn: (node: HTMLElement) => R | Promise<R>): Promise<R>
  evaluate<R>(fn: (node: HTMLElement, arg: number) => R | Promise<R>, arg: number): Promise<R>
  evaluateAll<R>(fn: (nodes: Element[]) => R | Promise<R>): Promise<R>
  getByRole(role: 'button', options: {name: string; exact: boolean}): FeedLocator
  click(): Promise<void>; count(): Promise<number>
  dispatchEvent(type: string, init: {deltaY: number}): Promise<void>
  waitFor(options: {state: 'hidden'}): Promise<void>
}
type FeedPage = {
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>
  getByTestId(id: string): FeedLocator
  getByRole(role: 'button', options: {name: string; exact: boolean}): FeedLocator
  locator(selector: string): FeedLocator
}

// Measure the rendered contract, including mixed content and retained cards.
export async function inspectEntryLayout(page: Pick<FeedPage, 'getByTestId'>) {
  const rows = await page.getByTestId('feed-entry').evaluateAll(nodes => nodes.flatMap(node => {
    const content = node.querySelector('[data-testid="message-content"]')
    const metadata = node.querySelector('[data-testid="message-metadata"]')
    if (!content || !metadata || !node.getClientRects().length) return []
    const role = (node as HTMLElement).dataset.role, right = role === 'user'
    const edge = (element: Element) => {const box = element.getBoundingClientRect(); return right ? box.right : box.left}
    const time = node.querySelector('[data-testid="message-time"]')
    if (!time) return []
    const copy = metadata.querySelector('[aria-label="Copy message"]')
    return [{role, gap: metadata.getBoundingClientRect().top - content.getBoundingClientRect().bottom,
      timeHeight: time.getBoundingClientRect().height, copyHeight: copy?.getBoundingClientRect().height,
      offsets: [metadata, ...content.querySelectorAll('[data-testid="message-bubble"], [data-testid="attachment-gallery"], [data-testid="conversation-surface"]')]
        .map(element => ({kind: element.getAttribute('data-testid'), distance: Math.abs(edge(element) - edge(node))}))}]
  }))
  assert.ok(rows.length > 0, 'The geometry witness must inspect committed entries')
  for (const row of rows) {
    assert.ok(Math.abs(row.gap - 4) < 1, 'Every entry has the same content/time gap: ' + JSON.stringify(row))
    assert.equal(row.timeHeight, 16)
    if (row.copyHeight) assert.ok(row.copyHeight <= row.timeHeight + 2, 'Copy fits the time line')
    assert.ok(row.offsets.every(value => value.distance <= 1), 'Content and metadata share their role edge: ' + JSON.stringify(row))
  }
  return rows
}

// Inspect every retained window and virtualized row, not only the last reply.
// Clipboard transport is captured in this isolated page; the real message action
// still runs, without replacing the operator's OS clipboard.
export async function inspectConversationFeed(page: FeedPage, records: HistoryPage['records']) {
  const answers = new Map<string, string>(), surfaces = new Set<string>()
  for (const record of records) {
    const value = record.content
    if (!isObject(value)) continue
    if (record.direction === 'input' && isObject(value.inputResponse)) {
      const answer = value.inputResponse
      assert.ok(Array.isArray(answer.labels) && typeof answer.text === 'string')
      answers.set(record.id, answer.status === 'declined' ? 'Declined' : [...answer.labels, answer.text].filter(Boolean).join(' · '))
    } else if (record.direction === 'input' && isObject(value.interactionResponse)) {
      const answer = value.interactionResponse
      answers.set(record.id, answer.action === 'accept' ? answer.values ? 'Form submitted' : 'Continued'
        : answer.action === 'decline' ? 'Request declined' : 'Request cancelled')
    } else if (record.direction === 'output' && Array.isArray(value.presentation) && value.presentation.every(item => isObject(item) && 'surface' in item)) {
      surfaces.add(record.id)
    }
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async (text: string) => {
      window.dispatchEvent(new CustomEvent('berry:clipboard', {detail: text}))
    }}})
  })
  const seen = new Map<string, string>(), copied = new Map<string, string>(), checkedSurfaces = new Set<string>()
  const feed = page.getByTestId('conversation-history')
  const settle = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const inspect = async () => {
    // A virtualizer can retain hidden, inert rows to preserve embedded forms.
    // Inspect the presented rows as each window scrolls; final coverage still
    // requires every original answer and surface to have been visited.
    const rows = await page.getByTestId('conversation-message').evaluateAll(nodes => nodes
      .filter(node => getComputedStyle(node).visibility === 'visible' && !node.closest('[inert]'))
      .map(node => ({
      id: (node as HTMLElement).dataset.messageId!, text: (node as HTMLElement).innerText,
    })))
    for (const {id, text} of rows) {
      seen.set(id, text)
      // IDs come from original History, never a user-authored selector.
      const message = page.locator('[data-message-id=' + JSON.stringify(id) + ']')
      const expected = answers.get(id)
      if (expected !== undefined && !copied.has(id)) {
        assert.ok(text.includes(expected), 'Retained answer is absent from its message: ' + JSON.stringify({id, expected, text: text.slice(0, 1024)}))
        assert.ok(!/"(?:inputResponse|interactionResponse|rawInput|toolCallId|surface)"\s*:/u.test(text), 'Service payload leaked into the answer: ' + id)
        // Activating a mounted row must not scroll it into view and evict the
        // next virtualized row from the snapshot being inspected.
        const copy = await message.getByRole('button', {name: 'Copy message', exact: true}).evaluate(node => new Promise<string>((resolve, reject) => {
          const copied = (event: Event) => {clearTimeout(timeout); resolve((event as CustomEvent<string>).detail)}
          const timeout = setTimeout(() => {
            window.removeEventListener('berry:clipboard', copied)
            reject(new Error('Copy message did not write the clipboard: ' + node.closest('[data-message-id]')?.getAttribute('data-message-id')))
          }, 5000)
          window.addEventListener('berry:clipboard', copied, {once: true})
          node.click()
        }))
        assert.equal(copy, expected, 'Copy must contain the displayed answer, without a protocol envelope: ' + id)
        copied.set(id, copy)
      }
      if (surfaces.has(id)) {
        assert.equal(await message.getByRole('button', {name: 'Copy message', exact: true}).count(), 0, 'A surface address is not copyable message text')
        checkedSurfaces.add(id)
      }
    }
  }
  // Scroll within each bounded history window; loading an earlier window can
  // replace rows entirely, so inspect before and after every move.
  for (let windows = 0; windows < 256; windows++) {
    await feed.dispatchEvent('wheel', {deltaY: 100000})
    await feed.evaluate(node => {node.scrollTop = node.scrollHeight})
    await settle()
    for (let step = 0; step < 512; step++) {
      const top = await feed.evaluate(node => node.scrollTop)
      await inspect()
      await feed.dispatchEvent('wheel', {deltaY: -1})
      await feed.evaluate((node, top) => {node.scrollTop = Math.max(0, top - Math.max(100, node.clientHeight / 2))}, top)
      await settle()
      if (top <= 1) break
      assert.ok(step < 511, 'Conversation window exceeded the bounded scroll audit')
    }
    const earlier = page.getByRole('button', {name: 'Earlier messages', exact: true})
    if (!await earlier.count()) {
      assert.deepEqual([...copied.keys()].sort(), [...answers.keys()].sort(), 'Every retained answer must be inspected, including earlier pages')
      assert.deepEqual([...checkedSurfaces].sort(), [...surfaces].sort(), 'Every retained standalone surface must be inspected')
      return {rows: [...seen].map(([id, text]) => ({id, text})), answers: [...copied].map(([id, text]) => ({id, text})), surfaces: [...checkedSurfaces], windows: windows + 1}
    }
    await earlier.click()
    await page.getByRole('button', {name: 'Loading messages…', exact: true}).waitFor({state: 'hidden'})
    await settle()
  }
  throw new Error('Conversation exceeded the bounded history audit')
}
