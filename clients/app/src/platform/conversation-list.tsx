import {memo, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactElement} from 'react'
import type {MessageView, ReadingAnchor} from '../conversation.ts'
import {useStyle} from '../ui/style.tsx'
import {useWindowInset} from '../ui/window-inset.tsx'
import {readingAnchor, useEmbeddedReading} from './reading'
import {fadeUnderBar} from './window-bar'
import type {ConversationListProps} from './conversation-list.types.ts'

type Placement = Readonly<{kind: 'end'} | {kind: 'anchor'; anchor: ReadingAnchor}>
// How near an edge a reader's movement pages the window, and how close to the
// end counts as the end, in CSS pixels; and how long after the reader's own
// input a scroll is still theirs, in milliseconds.
const pagingMargin = 800, endTolerance = 2, inputWindow = 500

// The conversation is one native scroller over the bounded window of messages
// the machine pages (at most 128 entries), as Signal, Telegram and Element
// draw theirs: no per-message virtualization. It lays out bottom-up around one
// chronological column, so the browser owns the reader's position. At the end
// (scrollTop 0) the view stays pinned while answers stream and arrive; reading
// higher, CSS scroll anchoring keeps the visible message still while anything
// above or below changes size or the window pages. The list itself writes the
// position only for explicit navigation: opening at a bookmark, going to the
// latest messages, re-pinning a window paged at its own end, and settling
// within a pixel or two of the end once a gesture is over.
// A row of the window draws again only when its message or its revision
// changes, so an arriving or streaming message redraws itself, not the window.
const Row = memo(function Row({message, render}: {message: MessageView; revision: string; render(message: MessageView): ReactElement}) {
  return render(message)
}, (previous, next) => previous.message === next.message && previous.revision === next.revision)

export function ConversationList({ref, conversation, state, inset, header, footer, empty, renderItem, revision, onAtBottom}: ConversationListProps) {
  const {color, scaled, measure} = useStyle(), under = useWindowInset()
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const column = {boxSizing: 'border-box' as const, width: '100%', maxWidth: measure.contentWidth, marginInline: 'auto', paddingInline: scaled(18), display: 'flow-root'}
  const placement = useRef<Placement | undefined>(state.anchor ? {kind: 'anchor', anchor: state.anchor} : {kind: 'end'})
  const paging = useRef<ReadingAnchor | undefined>(undefined)
  const shown = useRef<readonly string[]>([]), lastTop = useRef(0), atEnd = useRef<boolean | undefined>(undefined)
  const latestState = useRef({state, conversation}); latestState.current = {state, conversation}
  useEmbeddedReading(node)

  const place = (view: HTMLDivElement, target: Placement) => {
    if (target.kind === 'end') {view.scrollTop = 0; return}
    const row = [...view.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === target.anchor.id)
    if (!row) {view.scrollTop = 0; return}
    // The anchor's offset is how far the viewport's top lies below the row's top.
    view.scrollBy({top: row.getBoundingClientRect().top - view.getBoundingClientRect().top + target.anchor.offset, behavior: 'instant'})
  }
  // Whether the reader is at the conversation's live end, reported only on change.
  const report = (view: HTMLDivElement) => {
    const value = -view.scrollTop <= endTolerance && !latestState.current.conversation.hasNewer
    if (value !== atEnd.current) {atEnd.current = value; onAtBottom(value)}
    return value
  }
  const remember = () => {
    if (!node) return
    latestState.current.conversation.remember(report(node) ? null : readingAnchor(node) ?? null)
  }

  // A new window places the reader once, at the bookmark or the end. A window
  // paged from the one shown keeps them by anchoring; only at the scroll origin,
  // where the browser selects no anchor, does the list re-pin the paged anchor.
  useLayoutEffect(() => {
    if (!node) return
    const ids = state.messages.map(message => message.id), previous = shown.current
    shown.current = ids
    const overlaps = ids.some(id => previous.includes(id))
    const target = placement.current ?? (!overlaps && ids.length ? state.anchor ? {kind: 'anchor', anchor: state.anchor} as const : {kind: 'end'} as const : undefined)
    if (target && ids.length) {placement.current = undefined; paging.current = undefined; place(node, target)}
    else if (paging.current && overlaps && !state.loadingHistory) {
      const anchor = paging.current, row = [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row => row.dataset.messageId === anchor.id)
      paging.current = undefined
      const drift = row ? row.getBoundingClientRect().top - node.getBoundingClientRect().top + anchor.offset : 0
      if (Math.abs(drift) > 1) node.scrollBy({top: drift, behavior: 'instant'})
    }
    lastTop.current = node.scrollTop
    report(node)
  }, [state.messages, state.loadingHistory, node])

  // Movement toward an edge pages the window; settling saves the bookmark.
  useLayoutEffect(() => {
    if (!node) return
    let frame: number | undefined, input = -Infinity
    // Anchoring moves the position too, as a window pages or content resizes;
    // only movement that follows the reader's own input may page again.
    const reading = () => {input = performance.now()}
    const page = (direction: 'older' | 'newer') => {
      paging.current = readingAnchor(node)
      remember()
      void latestState.current.conversation.history(direction)
    }
    // At the window's own edge the browser cannot scroll further, so the wheel
    // itself asks for the next window.
    const wheel = (event: WheelEvent) => {
      reading()
      const {state, conversation} = latestState.current
      if (state.loadingHistory || !event.deltaY || event.ctrlKey) return
      const toOldest = node.scrollHeight - node.clientHeight + node.scrollTop, toEnd = -node.scrollTop
      if (event.deltaY < 0 && toOldest <= endTolerance && conversation.hasOlder) page('older')
      else if (event.deltaY > 0 && toEnd <= endTolerance && conversation.hasNewer) page('newer')
    }
    const scroll = () => {
      const moved = node.scrollTop - lastTop.current
      lastTop.current = node.scrollTop
      report(node)
      const {state, conversation} = latestState.current
      if (state.loadingHistory || !moved || frame !== undefined || performance.now() - input > inputWindow) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        const toOldest = node.scrollHeight - node.clientHeight + node.scrollTop, toEnd = -node.scrollTop
        const direction = moved < 0 && toOldest < pagingMargin && conversation.hasOlder ? 'older'
          : moved > 0 && toEnd < pagingMargin && conversation.hasNewer ? 'newer' : undefined
        if (direction) page(direction)
      })
    }
    const settle = () => {
      // A gesture that stops a pixel short of the end means the end.
      if (node.scrollTop < 0 && -node.scrollTop <= endTolerance && !latestState.current.conversation.hasNewer) node.scrollTop = 0
      remember()
    }
    node.addEventListener('scroll', scroll, {passive: true})
    node.addEventListener('wheel', wheel, {passive: true})
    node.addEventListener('scrollend', settle)
    for (const kind of ['touchmove', 'keydown', 'pointerdown', 'berry:reading'] as const) node.addEventListener(kind, reading, {passive: true})
    return () => {
      node.removeEventListener('scroll', scroll); node.removeEventListener('wheel', wheel); node.removeEventListener('scrollend', settle)
      for (const kind of ['touchmove', 'keydown', 'pointerdown', 'berry:reading'] as const) node.removeEventListener(kind, reading)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [node])

  const latest = async () => {
    placement.current = {kind: 'end'}
    if (conversation.hasNewer) await conversation.history('latest')
    if (node && placement.current) {placement.current = undefined; place(node, {kind: 'end'})}
    conversation.remember(null)
  }
  useImperativeHandle(ref, () => ({remember, latest}))
  const submitted = useRef(state.followRequest)
  useLayoutEffect(() => {
    if (submitted.current === state.followRequest) return
    submitted.current = state.followRequest
    void latest()
  }, [state.followRequest])

  return <div ref={setNode} aria-label="Conversation history" data-testid="conversation-history" tabIndex={0}
    // The conversation reaches the window's top edge and passes under its bar, fading out beneath it,
    // and under the composer; its scroll padding states the edges they cover.
    style={{flex: 1, minHeight: 0, marginTop: -under, display: 'flex', flexDirection: 'column-reverse', overflowY: 'auto', overflowX: 'hidden',
      overflowAnchor: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable', scrollPaddingTop: under, scrollPaddingBottom: inset,
      background: color.ground, ...fadeUnderBar(under)}}>
    {/* One chronological column; a short conversation starts at the top. */}
    <div style={{flex: 'none', marginBottom: 'auto'}}>
      <div style={{...column, paddingTop: scaled(12) + under}}>{header}</div>
      {state.messages.map(message => <div key={message.id} style={column}><Row message={message} revision={revision(message)} render={renderItem} /></div>)}
      <div style={{...column, paddingBottom: inset}}>{state.messages.length ? null : empty}{footer}</div>
    </div>
  </div>
}
