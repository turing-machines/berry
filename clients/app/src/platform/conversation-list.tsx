import {Children, cloneElement, isValidElement, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement} from 'react'
import {Virtuoso, type ListProps, type VirtuosoHandle} from 'react-virtuoso'
import {useStyle} from '../ui/style.tsx'
import {useWindowInset} from '../ui/window-inset.tsx'
import {readingAnchor, useReadingGesture} from './reading'
import type {ConversationListProps} from './conversation-list.types.ts'

// One list owns scrolling through bounded, overlapping reading windows. Stable
// message keys and a semantic bookmark preserve the reader and retained UI.
export function ConversationList(props: ConversationListProps) {
  return <HistoryWindow {...props} />
}

// The conversation column, as wide as the style's content measure.
function useColumn() {
  const {measure, scaled} = useStyle()
  return {boxSizing: 'border-box' as const, width: '100%', maxWidth: measure.contentWidth, marginInline: 'auto', paddingInline: scaled(18), display: 'flow-root'}
}
type Context = Pick<ConversationListProps, 'header' | 'footer' | 'inset'> & {empty: ConversationListProps['empty'] | null; under: number; onLayout(): void}
function Header({context}: {context?: Context}) {
  const column = useColumn(), {scaled} = useStyle()
  return <div style={{...column, paddingTop: scaled(12) + (context?.under ?? 0)}}>{context?.header}</div>
}
function Footer({context}: {context?: Context}) {
  const column = useColumn()
  return <div style={{...column, paddingBottom: context?.inset}}>{context?.empty}{context?.footer}</div>
}
type RowProps = ComponentProps<'div'> & {'data-index'?: number | undefined; 'data-retained'?: boolean | undefined}
type RetainedRow = {element: ReactElement<RowProps>; index: number; used: number}

// Scrolling is not closing an interface. Keep a bounded set of recently viewed
// rows in this same DOM parent, in their original order. Reparenting an iframe
// (even without a React remount) would reload its document and lose local state.
// Hidden rows take no space and have no measurement index, focus or hit targets.
// The virtualizer remains the only owner of visible row sizes and scroll offsets.
function RetainedList({children, style, context, ...props}: ListProps & {context?: Context}) {
  const committed = useRef({tick: 0, rows: new Map<string, RetainedRow>()})
  const tick = committed.current.tick + 1, rows = new Map(committed.current.rows), visible = new Set<string>()
  for (const child of Children.toArray(children)) {
    if (!isValidElement<RowProps>(child) || child.key === null || child.props['data-index'] === undefined) continue
    const key = String(child.key)
    visible.add(key)
    rows.set(key, {element: child, index: child.props['data-index'], used: tick})
  }
  const inactive = [...rows].filter(([key]) => !visible.has(key)).sort((a, b) => b[1].used - a[1].used)
  for (const [key] of inactive.slice(48)) rows.delete(key)
  useLayoutEffect(() => {committed.current = {tick, rows}; context?.onLayout()})
  return <div {...props} style={{...style, position: 'relative'}}>
    {[...rows].sort((a, b) => a[1].index - b[1].index).map(([key, {element}]) => cloneElement(element, visible.has(key) ? {
      'data-retained': undefined,
    } : {
      'data-index': undefined, 'data-retained': true, 'aria-hidden': true, inert: true,
      style: {...element.props.style, position: 'absolute', top: 0, left: 0, width: '100%', height: 0,
        overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none'},
    }))}
  </div>
}
const components = {Header, Footer, List: RetainedList}

function HistoryWindow({ref, conversation, state, inset, header, footer, empty, renderItem, onAtBottom}: ConversationListProps) {
  const {color} = useStyle(), under = useWindowInset(), column = useColumn()
  const virtuoso = useRef<VirtuosoHandle>(null)
  const [node, setNode] = useState<HTMLElement | null>(null)
  // The virtualizer hides its list until it sees itself scroll to an initial
  // index. A window already showing its latest row never scrolls, so it stayed
  // blank until the person scrolled. Only a reader's bookmark is such an index;
  // the latest row is reached by following, as for every new message.
  const [initial] = useState(() => {
    const index = state.anchor ? state.messages.findIndex(message => message.id === state.anchor!.id) : -1
    return index >= 0 ? {index, align: 'start' as const, offset: state.anchor!.offset} : undefined
  })
  const following = useRef(!state.anchor && !conversation.hasNewer)
  const readingMode = useRef<'gesture' | 'disclosure' | undefined>(undefined)
  const scrolling = useRef(false), lastGesture = useRef(-Infinity)
  const pagingDirection = useRef<'older' | 'newer' | undefined>(undefined)
  const resumeOnScroll = useRef(false)
  const scrollPosition = useRef(0)
  const mounted = useRef(false), submitted = useRef(state.followRequest)
  const committed = useRef({messages: state.messages, first: 1000000000})
  const overlap = state.messages.findIndex(message => committed.current.messages.some(old => old.id === message.id))
  const previous = overlap < 0 ? -1 : committed.current.messages.findIndex(message => message.id === state.messages[overlap]!.id)
  const firstItemIndex = overlap < 0 ? committed.current.first : committed.current.first + previous - overlap
  useLayoutEffect(() => {committed.current = {messages: state.messages, first: firstItemIndex}})
  useLayoutEffect(() => {
    if (overlap >= 0 || !state.messages.length) return
    const index = state.anchor ? state.messages.findIndex(message => message.id === state.anchor!.id) : -1
    if (index >= 0) virtuoso.current?.scrollToIndex({index, align: 'start', offset: state.anchor!.offset, behavior: 'auto'})
    // A newly loaded window opens at its latest row through the virtualizer,
    // which renders that row as it scrolls; a pixel offset from estimated
    // heights would show an empty list until the next frame.
    else if (following.current) {virtuoso.current?.scrollToIndex({index: state.messages.length - 1, align: 'end', behavior: 'auto'}); scheduleFollow()}
  }, [state.messages])
  const bookmarkFrame = useRef<number | undefined>(undefined), followFrame = useRef<number | undefined>(undefined)
  const scheduleFollow = () => {
    if (!following.current || followFrame.current !== undefined) return
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = undefined
      if (following.current && node) virtuoso.current?.scrollTo({top: node.scrollHeight, behavior: 'auto'})
    })
  }
  const remember = () => {
    if (following.current || !mounted.current || state.loadingHistory) return
    const anchor = readingAnchor(node)
    if (anchor) conversation.remember(anchor)
  }
  const captureReading = () => {
    remember()
    // A fast wheel can move before its passive event and before the newly
    // visible virtual rows commit. Capture once after that commit as well. This
    // only saves a bookmark; it never writes the scroll position.
    if (bookmarkFrame.current !== undefined) cancelAnimationFrame(bookmarkFrame.current)
    bookmarkFrame.current = requestAnimationFrame(() => {bookmarkFrame.current = undefined; remember(); pageAtEdge()})
  }
  const intent = (value: boolean) => {
    following.current = value; onAtBottom(value)
    if (!value && followFrame.current !== undefined) {
      cancelAnimationFrame(followFrame.current); followFrame.current = undefined
    }
    if (value) {readingMode.current = undefined; conversation.remember(null)}
  }
  useReadingGesture(node, (down, disclosure) => {
    pagingDirection.current = down === undefined ? undefined : down ? 'newer' : 'older'
    lastGesture.current = performance.now()
    scrollPosition.current = node?.scrollTop ?? 0
    // A downward gesture at the end is explicit follow intent even when the
    // browser cannot move another pixel after a layout correction.
    if (down && node && node.scrollHeight - node.clientHeight - node.scrollTop <= 3 && !conversation.hasNewer) {
      intent(true); return
    }
    resumeOnScroll.current = down !== false
    readingMode.current = disclosure ? 'disclosure' : 'gesture'; intent(false)
    if (disclosure) {
      if (bookmarkFrame.current !== undefined) cancelAnimationFrame(bookmarkFrame.current)
      bookmarkFrame.current = undefined
      remember()
    } else captureReading()
  })
  const latest = async () => {
    intent(true)
    if (conversation.hasNewer) await conversation.history('latest')
    scheduleFollow()
  }
  useImperativeHandle(ref, () => ({remember, latest}))
  useLayoutEffect(() => {
    onAtBottom(following.current)
    mounted.current = true
    return () => {
      mounted.current = false
      if (bookmarkFrame.current !== undefined) cancelAnimationFrame(bookmarkFrame.current)
      if (followFrame.current !== undefined) cancelAnimationFrame(followFrame.current)
    }
  }, [])
  useLayoutEffect(() => {
    if (submitted.current === state.followRequest) return
    submitted.current = state.followRequest
    void latest()
  }, [state.followRequest])
  // One cancellable frame owns following for insertions, measured content and
  // composer growth. The virtualizer's delayed follow subscriptions can outlive
  // the gesture that disabled them, so its independent follow policy stays off.
  useLayoutEffect(() => {
    scheduleFollow()
  }, [state.messages, state.preview, inset, footer, node])
  const scroller = useCallback((value: HTMLElement | Window | null) => {
    setNode(value instanceof HTMLElement ? value : null)
  }, [])
  const preserveReading = () => {
    // Size notifications precede the virtualizer's DOM padding commit. Read the
    // actual row only after that commit, before paint, including restoration.
    // An in-flight user gesture remains authoritative over layout corrections.
    if (following.current || state.loadingHistory || !node) return
    if (readingMode.current === 'gesture' && scrolling.current || readingMode.current !== 'disclosure' && performance.now()-lastGesture.current<250) {
      // Measured rows can move after the last scroll event. During a gesture,
      // the actual reader position owns the bookmark, not its earlier offset.
      captureReading(); return
    }
    const anchor=conversation.snapshot().anchor
    const row=anchor && [...node.querySelectorAll<HTMLElement>('[data-message-id]')].find(row=>row.dataset.messageId===anchor.id)
    if (!anchor || !row || getComputedStyle(row).visibility!=='visible') return
    const offset=node.getBoundingClientRect().top-row.getBoundingClientRect().top
    const correction=anchor.offset-offset
    if (Math.abs(correction)>1)virtuoso.current?.scrollBy({top:correction,behavior:'auto'})
  }
  const pageAtEdge = () => {
    if (!node || !mounted.current || readingMode.current !== 'gesture' || state.loadingHistory) return
    const direction = pagingDirection.current === 'older' && node.scrollTop < 300 && conversation.hasOlder ? 'older'
      : pagingDirection.current === 'newer' && node.scrollHeight - node.clientHeight - node.scrollTop < 300 && conversation.hasNewer ? 'newer' : undefined
    if (direction) {remember(); void conversation.history(direction)}
  }
  // Every output kind, including pending input and streaming output, belongs to
  // this keyed list. Completion changes content, never the row's measured owner.
  return <Virtuoso ref={virtuoso} scrollerRef={scroller} data={state.messages} firstItemIndex={firstItemIndex} components={components}
    context={{header, footer, inset, under, empty: state.messages.length ? null : empty, onLayout: preserveReading}}
    aria-label="Conversation history" data-testid="conversation-history" tabIndex={0}
    // The conversation reaches the window's top edge and passes under its translucent bar.
    style={{flex: 1, minHeight: 0, marginTop: -under, background: color.ground, overflowAnchor: 'none', overscrollBehavior: 'contain', scrollbarGutter: 'stable'}}
    defaultItemHeight={120} {...(initial ? {initialTopMostItemIndex: initial} : {})} followOutput={false}
    skipAnimationFrameInResizeObserver
    atBottomThreshold={3} increaseViewportBy={{top: 1000, bottom: 1000}}
    isScrolling={value => {scrolling.current = value; if (!value && readingMode.current === 'gesture') captureReading()}}
    startReached={pageAtEdge} endReached={pageAtEdge}
    totalListHeightChanged={() => {
      // Measurements can move rows after scrolling has settled without another
      // scroll event. Persist the geometry from the committed padding next frame.
      if (!following.current && readingMode.current === 'gesture') {captureReading(); return}
      scheduleFollow()
    }}
    computeItemKey={(_index, message) => message.id}
    onScroll={() => {
      const view = node
      if (!view || !mounted.current || following.current) return
      // A virtualizer resize follow may already have been queued before a
      // disclosure. It cannot replace the reader's captured position.
      if (readingMode.current !== 'gesture') {
        if (readingMode.current === 'disclosure') preserveReading()
        return
      }
      // A queued programmatic scroll event can arrive between a wheel gesture
      // and its actual movement. It cannot undo the reader's new intent. A
      // resizing diagram can also move a bookmark down to the end. An upward
      // gesture never authorizes following again, even if that correction moves
      // down; only a subsequent downward gesture (or scrollbar/touch) can do so.
      const movement = view.scrollTop - scrollPosition.current
      scrollPosition.current = view.scrollTop
      if (readingMode.current === 'gesture' && pagingDirection.current === undefined && movement) pagingDirection.current = movement > 0 ? 'newer' : 'older'
      if (resumeOnScroll.current && movement > 0 && view.scrollHeight - view.clientHeight - view.scrollTop <= 3 && !conversation.hasNewer) intent(true)
      else captureReading()
      pageAtEdge()
    }}
    itemContent={(_index, message) => <div style={column}>{renderItem(message)}</div>} />
}
