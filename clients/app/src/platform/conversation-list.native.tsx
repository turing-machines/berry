import {useStyle} from '../ui/style.tsx'
import {createContext, useContext, useEffect, useLayoutEffect, useRef, useImperativeHandle, type ReactNode} from 'react'
import {FlatList, View, type LayoutChangeEvent, type StyleProp, type ViewStyle} from 'react-native'
import type {MessageView, ReadingAnchor} from '../conversation.ts'

import type {ConversationListProps} from './conversation-list.types.ts'

type RowLayout = {y: number; height: number}
const Layouts = createContext<(id: string, layout: RowLayout | null) => void>(() => {})
// Measure the list's cells, not a message's nested content: their offsets share
// the scroll view's coordinate system even when earlier rows are virtualized.
function Cell({children, item, style, onLayout, onFocusCapture}: {
  children: ReactNode; item: MessageView; style: StyleProp<ViewStyle>
  onLayout?: ((event: LayoutChangeEvent) => void) | undefined
  onFocusCapture?: ((event: FocusEvent) => void) | undefined
}) {
  const report = useContext(Layouts)
  useEffect(() => () => report(item.id, null), [report, item.id])
  return <View style={style} {...{onFocusCapture}} onLayout={event => {
    onLayout?.(event); report(item.id, event.nativeEvent.layout)
  }}>{children}</View>
}

export function ConversationList({ref, conversation, state, inset, header, footer, empty, renderItem, onAtBottom: setAtBottom}: ConversationListProps) {
  const {scaled, measure} = useStyle()
  const list = useRef<FlatList<MessageView>>(null), rows = useRef(new Map<string, RowLayout>())
  const windowStart = useRef(state.history?.start)
  if (windowStart.current !== state.history?.start) {rows.current.clear(); windowStart.current = state.history?.start}
  const current = useRef(state); current.current = state
  const followRequest = useRef(state.followRequest)
  const following = useRef(!state.anchor && !conversation.hasNewer), restoring = useRef<ReadingAnchor | null>(state.anchor ?? null)
  const gesture = {onScrollBeginDrag: () => {restoring.current = null; following.current = false}}
  const position = useRef(0), size = useRef({height: 0, viewport: 0}), frame = useRef<number | undefined>(undefined)
  const remember = () => {
    if (restoring.current || current.current.loadingHistory) return
    const visible = current.current.messages.find(message => {
      const row = rows.current.get(message.id)
      return row && row.y <= position.current + 1 && row.y + row.height > position.current + 1
    })
    if (visible) conversation.remember({id: visible.id, position: visible.position,
      offset: Math.max(0, position.current - rows.current.get(visible.id)!.y), ...(visible.transcript ? {transcript: visible.transcript} : {})})
  }
  const settle = () => {
    if (frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      const anchor = restoring.current
      if (anchor) {
        const row = rows.current.get(anchor.id)
        if (row) {
          position.current = Math.max(0, row.y + Math.min(anchor.offset, Math.max(0, row.height - 1)))
          list.current?.scrollToOffset({offset: position.current, animated: false})
        } else {
          const index = current.current.messages.findIndex(message => message.id === anchor.id)
          if (index >= 0 && rows.current.size) list.current?.scrollToIndex({index, viewOffset: -anchor.offset, animated: false})
        }
      } else if (following.current) {
        position.current = Math.max(0, size.current.height - size.current.viewport)
        list.current?.scrollToEnd({animated: false})
      }
    })
  }
  const report = useRef<(id: string, layout: RowLayout | null) => void>(() => {})
  // The callback remains stable for FlatList; all changing state is held in refs.
  report.current = (id, layout) => {
    if (layout) {rows.current.set(id, layout); settle(); if (!following.current) remember()}
    else rows.current.delete(id)
  }
  const reportLayout = useRef((id: string, layout: RowLayout | null) => report.current(id, layout)).current
  useLayoutEffect(() => {
    if (state.loadingHistory) return
    const ids = new Set(state.messages.map(message => message.id))
    for (const id of rows.current.keys()) if (!ids.has(id)) rows.current.delete(id)
    const submitted = followRequest.current !== state.followRequest
    followRequest.current = state.followRequest
    // A layout callback may have recorded a bookmark between send and commit.
    // The explicit submission takes precedence over that older measurement.
    const anchor = submitted ? null : state.anchor
    if (submitted) conversation.remember(null)
    const index = anchor ? state.messages.findIndex(message => message.id === anchor.id) : -1
    restoring.current = index >= 0 ? anchor! : null
    following.current = !anchor && !conversation.hasNewer
    setAtBottom(following.current)
    if (index >= 0) list.current?.scrollToIndex({index, viewOffset: -anchor!.offset, animated: false})
    else if (!following.current) {position.current = 0; list.current?.scrollToOffset({offset: 0, animated: false})}
    settle()
  }, [state.history?.start, state.loadingHistory, state.followRequest])
  useLayoutEffect(() => () => {if (frame.current !== undefined) cancelAnimationFrame(frame.current)}, [])
  const latest = async () => {
    restoring.current = null; following.current = true; setAtBottom(true); conversation.remember(null)
    if (conversation.hasNewer) await conversation.history('latest')
    settle()
  }
  useImperativeHandle(ref, () => ({remember, latest}))
  return (
    <Layouts.Provider value={reportLayout}>
    <FlatList ref={list} data={state.messages} keyExtractor={message => message.id} CellRendererComponent={Cell}
      accessibilityLabel="Conversation history" testID="conversation-history" style={{flex: 1}}
      initialNumToRender={12} maxToRenderPerBatch={12} windowSize={5} removeClippedSubviews={false}
      keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
      contentContainerStyle={{width: '100%', maxWidth: measure.contentWidth, alignSelf: 'center', paddingHorizontal: scaled(18),
        paddingTop: scaled(12), paddingBottom: inset}}
      onScrollToIndexFailed={({index, averageItemLength}) => {
        if (restoring.current) list.current?.scrollToOffset({offset: averageItemLength * index, animated: false})
      }}
      {...gesture}
      onScroll={({nativeEvent: {contentOffset, contentSize, layoutMeasurement}}) => {
        const atEnd = contentSize.height - layoutMeasurement.height - contentOffset.y <= 3
        if (restoring.current) return
        // Layout, virtualization and a shrinking pending footer also emit scroll
        // events. Only a reading gesture can interrupt following the latest input.
        if (atEnd || !following.current) {
          following.current = atEnd && !conversation.hasNewer
          setAtBottom(following.current)
        }
        position.current = contentOffset.y
        if (following.current && !atEnd) settle()
        if (following.current) conversation.remember(null); else remember()
        if (!following.current && !current.current.loadingHistory) {
          if (contentOffset.y < 300 && conversation.hasOlder) void conversation.history('older')
          else if (contentSize.height - layoutMeasurement.height - contentOffset.y < 300 && conversation.hasNewer) void conversation.history('newer')
        }
      }}
      onContentSizeChange={(_width, height) => {size.current.height = height; settle()}}
      onLayout={event => {size.current.viewport = event.nativeEvent.layout.height; settle()}}
      ListHeaderComponent={header} ListFooterComponent={footer} ListEmptyComponent={empty}
      renderItem={({item}) => renderItem(item)} />
    </Layouts.Provider>
  )
}
