import {useEffect, useRef, type RefObject} from 'react'

export type ReadingList = RefObject<{getScrollableNode(): unknown} | null>
export function readingEnd(list: ReadingList): number | undefined {
  const node = list.current?.getScrollableNode()
  if (!(node instanceof HTMLElement)) return undefined
  node.scrollTop = node.scrollHeight - node.clientHeight
  return node.scrollTop
}
function visibleRows(list: ReadingList) {
  const node = list.current?.getScrollableNode()
  if (!(node instanceof HTMLElement)) return undefined
  const bounds = node.getBoundingClientRect()
  return {node, top: bounds.top, bottom: bounds.bottom, rows: node.querySelectorAll<HTMLElement>('[data-message-id]')}
}

// Browser layout and RN cell measurements use different containing blocks.
// Read actual viewport geometry on web, including padding and fractional pixels.
export function readingAnchor(list: ReadingList) {
  const view = visibleRows(list)
  if (!view) return undefined
  for (const row of view.rows) {
    const bounds = row.getBoundingClientRect()
    if (bounds.bottom > view.top + 1 && bounds.top < view.bottom) return {id: row.dataset.messageId!, position: Number(row.dataset.position), offset: view.top - bounds.top}
  }
  return undefined
}

export function readingLayout(list: ReadingList, id: string) {
  const view = visibleRows(list), row = view && [...view.rows].find(row => row.dataset.messageId === id)
  if (!view || !row) return undefined
  const bounds = row.getBoundingClientRect()
  return {y: bounds.top - view.top + view.node.scrollTop, height: bounds.height}
}

// Distinguish a reader's gesture from the scroll events produced by measured
// restoration. Wheel input is not forwarded by React Native Web's View props.
export function useReadingGesture(list: ReadingList, interrupt: () => void) {
  const callback = useRef(interrupt); callback.current = interrupt
  useEffect(() => {
    const node = list.current?.getScrollableNode()
    if (!(node instanceof HTMLElement)) return
    const move = () => callback.current()
    const embedded = (event: Event) => {
      move()
      const delta = event instanceof CustomEvent ? event.detail : undefined
      if (typeof delta === 'number' && Number.isFinite(delta)) node.scrollTop += delta
    }
    const key = (event: KeyboardEvent) => {if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) move()}
    node.addEventListener('wheel', move, {passive: true})
    node.addEventListener('pointerdown', move, {passive: true})
    node.addEventListener('keydown', key)
    node.addEventListener('focusin', move)
    node.addEventListener('berry:reading', embedded)
    return () => {node.removeEventListener('wheel', move); node.removeEventListener('pointerdown', move); node.removeEventListener('keydown', key); node.removeEventListener('focusin', move); node.removeEventListener('berry:reading', embedded)}
  }, [list])
  return {onScrollBeginDrag: interrupt}
}
