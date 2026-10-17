import {useLayoutEffect} from 'react'

// Browser layout and RN cell measurements use different containing blocks.
// Read actual viewport geometry on web, including padding and fractional pixels.
export function readingAnchor(node: HTMLElement | null) {
  if (!node) return undefined
  const view = node.getBoundingClientRect()
  for (const row of node.querySelectorAll<HTMLElement>('[data-message-id]')) {
    if (getComputedStyle(row).visibility !== 'visible') continue
    const bounds = row.getBoundingClientRect()
    if (bounds.bottom > view.top + 1 && bounds.top < view.bottom) return {id: row.dataset.messageId!, position: Number(row.dataset.position), offset: view.top - bounds.top,
      ...(row.dataset.transcript ? {transcript: {reference: row.dataset.transcript, ordinal: Number(row.dataset.ordinal)}} : {})}
  }
  return undefined
}

// A sandboxed diagram keeps the wheel for its own zoom and hands the rest of a
// reading gesture to the feed as a `berry:reading` delta; the feed moves by it.
export function useEmbeddedReading(node: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!node) return
    const relay = (event: Event) => {
      const delta = event instanceof CustomEvent ? event.detail : undefined
      if (typeof delta === 'number' && Number.isFinite(delta)) node.scrollBy({top: delta, behavior: 'instant'})
    }
    node.addEventListener('berry:reading', relay)
    return () => node.removeEventListener('berry:reading', relay)
  }, [node])
}
