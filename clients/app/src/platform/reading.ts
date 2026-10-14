import {useLayoutEffect, useRef} from 'react'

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

// Distinguish a reader's gesture from the scroll events produced by measured
// restoration. Subscribe when the virtualizer supplies its actual scroll owner.
export function useReadingGesture(node: HTMLElement | null, interrupt: (down?: boolean, disclosure?: boolean) => void) {
  const callback = useRef(interrupt); callback.current = interrupt
  useLayoutEffect(() => {
    if (!node) return
    const move = (down?: boolean, disclosure = false) => callback.current(down, disclosure)
    const touch = () => move()
    // Passive wheel events may arrive after compositor scrolling has already
    // reached zero. An upward gesture on an overflowing list is still reading
    // intent; testing scrollTop > 0 here loses fast Page/Home-sized movements.
    const canScroll = () => node.scrollHeight - node.clientHeight > 3
    const isDisclosure = (target: EventTarget | null) => target instanceof Element && !!target.closest('button[aria-expanded], [role="button"][aria-expanded]')
    const embedded = (event: Event) => {
      const delta = event instanceof CustomEvent ? event.detail : undefined
      move(typeof delta === 'number' && Number.isFinite(delta) ? delta > 0 : undefined)
      if (typeof delta === 'number' && Number.isFinite(delta)) node.scrollTop += delta
    }
    const key = (event: KeyboardEvent) => {
      if (isDisclosure(event.target) && ['Enter', ' '].includes(event.key)) {move(false, true); return}
      if (event.target instanceof Element && event.target.closest('input, textarea, select, button, a, [contenteditable="true"]')) return
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)
        && canScroll())
        move(['ArrowDown', 'PageDown', 'End'].includes(event.key) || event.key === ' ' && !event.shiftKey)
    }
    const wheel = (event: WheelEvent) => {if (event.deltaY && !event.ctrlKey && canScroll()) move(event.deltaY > 0)}
    const pointer = (event: PointerEvent) => {
      // Stop following in the preceding input event, before the click batches
      // expansion with a virtualizer that still has its former follow props.
      if (isDisclosure(event.target)) {move(false, true); return}
      // The scrollbar is user input too. Clicking/copying a message is not a
      // request to leave the bottom, and focus changes must never own scrolling.
      if (event.clientX >= node.getBoundingClientRect().left + node.clientWidth) move()
    }
    const disclosure = (event: MouseEvent) => {
      // Expanding retained content is explicit reading intent. Capture before
      // React changes its height, so following cannot jump to the new bottom.
      // Copy actions have no expansion state and keep their existing policy.
      if (isDisclosure(event.target)) move(false, true)
    }
    node.addEventListener('wheel', wheel, {passive: true})
    node.addEventListener('pointerdown', pointer, {passive: true})
    node.addEventListener('touchmove', touch, {passive: true})
    node.addEventListener('keydown', key)
    node.addEventListener('berry:reading', embedded)
    node.addEventListener('click', disclosure, true)
    return () => {node.removeEventListener('wheel', wheel); node.removeEventListener('pointerdown', pointer); node.removeEventListener('touchmove', touch); node.removeEventListener('keydown', key); node.removeEventListener('berry:reading', embedded); node.removeEventListener('click', disclosure, true)}
  }, [node])
}
