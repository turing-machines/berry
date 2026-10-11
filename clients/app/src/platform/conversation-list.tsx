import {metrics} from '../ui/tokens.ts'
import {useCallback, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react'
import {Virtuoso, type VirtuosoHandle} from 'react-virtuoso'
import {useTheme} from '../ui/theme.tsx'
import {readingAnchor, useReadingGesture} from './reading'
import type {ConversationListProps} from './conversation-list.types.ts'

// History replaces bounded windows atomically. Each window has its own size
// measurements; a semantic bookmark, never an old estimated pixel offset, is
// the initial location of the replacement. Composer and conversation stay alive.
export function ConversationList(props: ConversationListProps) {
  return <HistoryWindow key={props.state.history?.start ?? 'opening'} {...props} />
}

const column = {boxSizing: 'border-box' as const, width: '100%', maxWidth: metrics.contentWidth,
  marginInline: 'auto', paddingInline: 18, display: 'flow-root'}
type Context = Pick<ConversationListProps, 'header' | 'footer' | 'inset'> & {empty: ConversationListProps['empty'] | null}
function Header({context}: {context?: Context}) {
  return <div style={{...column, paddingTop: 12}}>{context?.header}</div>
}
function Footer({context}: {context?: Context}) {
  return <div style={{...column, paddingBottom: context?.inset}}>{context?.empty}{context?.footer}</div>
}
const components = {Header, Footer}

function HistoryWindow({ref, conversation, state, inset, header, footer, empty, renderItem, onAtBottom}: ConversationListProps) {
  const {color} = useTheme()
  const virtuoso = useRef<VirtuosoHandle>(null)
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [initial] = useState(() => {
    const index = state.anchor ? state.messages.findIndex(message => message.id === state.anchor!.id) : -1
    return index >= 0 ? {index, align: 'start' as const, offset: state.anchor!.offset}
      : state.anchor || conversation.hasNewer ? {index: 0, align: 'start' as const}
        : {index: Math.max(0, state.messages.length - 1), align: 'end' as const}
  })
  const following = useRef(!state.anchor && !conversation.hasNewer)
  const userScroll = useRef(false)
  const resumeOnScroll = useRef(false)
  const scrollPosition = useRef(0)
  const [follow, setFollow] = useState(following.current)
  const mounted = useRef(false), submitted = useRef(state.followRequest)
  const bookmarkFrame = useRef<number | undefined>(undefined)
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
    bookmarkFrame.current = requestAnimationFrame(() => {bookmarkFrame.current = undefined; remember()})
  }
  const intent = (value: boolean) => {
    following.current = value; setFollow(value); onAtBottom(value)
    if (value) {userScroll.current = false; conversation.remember(null)}
  }
  useReadingGesture(node, down => {
    scrollPosition.current = node?.scrollTop ?? 0
    // A downward gesture at the end is explicit follow intent even when the
    // browser cannot move another pixel after a layout correction.
    if (down && node && node.scrollHeight - node.clientHeight - node.scrollTop <= 3 && !conversation.hasNewer) {
      intent(true); return
    }
    resumeOnScroll.current = down !== false
    userScroll.current = true; intent(false)
    captureReading()
  })
  const latest = async () => {
    intent(true)
    if (conversation.hasNewer) await conversation.history('latest')
    virtuoso.current?.scrollToIndex({index: 'LAST', align: 'end', behavior: 'auto'})
  }
  useImperativeHandle(ref, () => ({remember, latest}))
  useLayoutEffect(() => {
    onAtBottom(following.current)
    mounted.current = true
    return () => {
      mounted.current = false
      if (bookmarkFrame.current !== undefined) cancelAnimationFrame(bookmarkFrame.current)
    }
  }, [])
  useLayoutEffect(() => {
    if (submitted.current === state.followRequest) return
    submitted.current = state.followRequest
    void latest()
  }, [state.followRequest])
  // Streaming text, media and composer growth are measured by the virtualizer.
  // Its own follow policy owns the correction; there is no scrollToEnd loop or
  // competing browser scroll anchoring. Passing false also disables resize follow.
  useLayoutEffect(() => {
    if (following.current) virtuoso.current?.autoscrollToBottom()
  }, [state.messages, state.preview, inset, footer])
  const scroller = useCallback((value: HTMLElement | Window | null) => {
    setNode(value instanceof HTMLElement ? value : null)
  }, [])
  // The footer has a separate measured lifetime. Appending a message must never
  // transfer a tall streaming preview's cached height to that new message index.
  return <Virtuoso ref={virtuoso} scrollerRef={scroller} data={state.messages} components={components}
    context={{header, footer, inset, empty: state.messages.length ? null : empty}}
    aria-label="Conversation history" data-testid="conversation-history" tabIndex={0}
    style={{flex: 1, minHeight: 0, background: color.ground, overflowAnchor: 'none', overscrollBehavior: 'contain', scrollbarGutter: 'stable'}}
    defaultItemHeight={120} initialTopMostItemIndex={initial} followOutput={follow ? 'auto' : false}
    skipAnimationFrameInResizeObserver
    atBottomThreshold={3} increaseViewportBy={{top: 500, bottom: 300}}
    totalListHeightChanged={() => {
      // Late images/diagrams can resize without a parent React update. Correct
      // against the virtualizer's measured extent, including a shrinking footer.
      if (following.current && state.messages.length) virtuoso.current?.scrollToIndex({index: 'LAST', align: 'end', behavior: 'auto'})
      else {
        // The same measured-size notification preserves a reader's semantic
        // bookmark when an attachment above it grows. Read the current bookmark:
        // user scroll events can precede React's next render of these props.
        const anchor = conversation.snapshot().anchor
        const row = anchor && [...node?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []]
          .find(row => row.dataset.messageId === anchor.id)
        if (!anchor || !row || getComputedStyle(row).visibility !== 'visible' || state.loadingHistory) return
        const offset = node!.getBoundingClientRect().top - row.getBoundingClientRect().top
        const index = state.messages.findIndex(message => message.id === anchor.id)
        if (index >= 0 && Math.abs(offset - anchor.offset) > 1)
          virtuoso.current?.scrollToIndex({index, align: 'start', offset: anchor.offset, behavior: 'auto'})
      }
    }}
    computeItemKey={(_index, message) => message.id}
    onScroll={() => {
      const view = node
      if (!view || !mounted.current || following.current || !userScroll.current) return
      // A queued programmatic scroll event can arrive between a wheel gesture
      // and its actual movement. It cannot undo the reader's new intent. A
      // resizing diagram can also move a bookmark down to the end. An upward
      // gesture never authorizes following again, even if that correction moves
      // down; only a subsequent downward gesture (or scrollbar/touch) can do so.
      const movement = view.scrollTop - scrollPosition.current
      scrollPosition.current = view.scrollTop
      if (resumeOnScroll.current && movement > 0 && view.scrollHeight - view.clientHeight - view.scrollTop <= 3 && !conversation.hasNewer) intent(true)
      else captureReading()
    }}
    itemContent={(index, message) => <div style={column}>{renderItem(message, index)}</div>} />
}
