import assert from 'node:assert/strict'

// The browser and packaged desktop pin different Playwright versions. Require
// only the shared operation used by this check, not either entire Page API.
type FeedLocator = {evaluateAll<R>(fn: (nodes: Element[]) => R | Promise<R>): Promise<R>}

// Measure the rendered contract, including mixed content and retained cards.
export async function inspectEntryLayout(page: {getByTestId(id: string): FeedLocator}) {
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
