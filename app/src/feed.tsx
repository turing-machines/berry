import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
} from 'react'
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'

import { C } from './theme'

const WEB = Platform.OS === 'web'
/** Chrome/Firefox/Edge pin natively via CSS scroll anchoring; stable Safari has none. */
const ANCHORED =
  WEB && typeof CSS !== 'undefined' && !!(CSS as any).supports?.('overflow-anchor: auto')

/**
 * Web rows opt OUT of browser anchoring so the 1px sentinel below the last
 * row is always the anchor node — Ryan Hunt's pin-to-bottom, the way the
 * engine that implemented scroll anchoring says to do it.
 */
const Cell = (props: any) => (
  <View {...props} style={[props.style, { overflowAnchor: 'none' } as any]} />
)

export type FeedHandle = {
  /** Return to live: scroll to the end and re-follow. */
  jump: () => void
  /** Bring an index into view (0.4 viewport position), detaching follow. */
  scrollToIndex: (index: number) => void
}

/**
 * The feed: the client's one infinite list over tape-shaped data — SSOT.
 * The transcript, every line's screen and the tape viewer ride this exact
 * mechanism.
 *
 * The stone-house contract:
 * - the list is BORN at the end. While rows measure themselves in stages —
 *   the storm every bottom-anchored list goes through — it works under a
 *   veil: invisible, silently re-pinned on every growth. It is revealed in
 *   one frame, already standing on the newest entry, when the content has
 *   been quiet for a beat (or at the hard deadline). The reader never sees
 *   a jump because the dance happens off stage;
 * - once revealed: while following, the list hugs the bottom through both
 *   appends and late reflows; once the reader scrolls up, NOTHING moves
 *   their view — the ↓ pill returns to live;
 * - nearing the top pages older history in without moving what the reader
 *   is looking at, and never before the reveal.
 */
export const Feed = forwardRef<
  FeedHandle,
  {
    data: readonly any[]
    keyExtractor: (item: any) => string
    renderItem: (info: { item: any; index: number }) => ReactElement | null
    onOlder?: () => void
    header?: ReactElement | null
    empty?: ReactElement | null
    /** Live-follow; off for a filtered or frozen view (renders immediately, no anchoring). */
    follow?: boolean
    contentContainerStyle?: object
  }
>(function Feed(
  { data, keyExtractor, renderItem, onOlder, header, empty, follow = true, contentContainerStyle },
  handle,
) {
  const list = useRef<FlatList<any>>(null)
  const following = useRef(true)
  const prevFirst = useRef<string | null>(null)
  const prevHeight = useRef(0)
  const readyRef = useRef(false)
  const [ready, setReady] = useState(false)
  const [away, setAway] = useState(false)
  const lastHeight = useRef(0)
  const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const deadline = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const pin = () => list.current?.scrollToOffset({ offset: 1e7, animated: false })

  const reveal = () => {
    if (readyRef.current) return
    readyRef.current = true
    pin()
    requestAnimationFrame(() => {
      pin()
      setReady(true)
    })
  }

  // A frozen view needs no anchoring; a live one reveals on quiet content,
  // or at the hard deadline if the content never settles.
  useEffect(() => {
    if (!follow) {
      readyRef.current = true
      setReady(true)
      return
    }
    deadline.current = setTimeout(reveal, 1500)
    return () => {
      clearTimeout(deadline.current)
      clearTimeout(quiet.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Appends while live: hug the bottom. Detached readers are never moved.
  useEffect(() => {
    if (readyRef.current && follow && following.current) pin()
  }, [data.length, follow])

  // Prepended history must not move the reader. Anchoring browsers do this
  // natively (scroll offset > 0); the rest get the classic scrollHeight
  // delta — Telegram's formula, applied before paint.
  useEffect(() => {
    const first = data.length ? keyExtractor(data[0]) : null
    const node: any = (list.current as any)?.getScrollableNode?.()
    if (
      WEB &&
      !ANCHORED &&
      readyRef.current &&
      node &&
      prevFirst.current &&
      first &&
      first !== prevFirst.current &&
      !following.current
    )
      node.scrollTop += node.scrollHeight - prevHeight.current
    prevFirst.current = first
    if (node) prevHeight.current = node.scrollHeight
  })

  const rejoin = () => {
    following.current = true
    setAway(false)
    pin()
  }

  useImperativeHandle(handle, () => ({
    jump: rejoin,
    scrollToIndex: (index: number) => {
      following.current = false
      list.current?.scrollToIndex({ index, viewPosition: 0.4, animated: false })
    },
  }))

  return (
    <View style={s.flex}>
      <View style={[s.flex, !ready && s.veil]}>
        <FlatList
          ref={list}
          data={data as any[]}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          contentContainerStyle={contentContainerStyle}
          onScroll={(e) => {
            if (!readyRef.current) return
            const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
            const f = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48
            following.current = f
            setAway((a) => (a === !f ? a : !f))
          }}
          scrollEventThrottle={64}
          onContentSizeChange={(_w, h) => {
            if (!readyRef.current) {
              // The measuring storm, off stage: stay pinned, reveal after a
              // quiet beat — measured, not guessed.
              if (h !== lastHeight.current) {
                lastHeight.current = h
                pin()
                clearTimeout(quiet.current)
                quiet.current = setTimeout(reveal, 250)
              }
              return
            }
            if (follow && following.current) pin()
          }}
          onStartReached={() => readyRef.current && onOlder?.()}
          onStartReachedThreshold={0.6}
          // The industry verdict for RN-web chat: RN's estimated-offset
          // virtualizer is itself the jitter (cells re-measure as they
          // mount, everything below shifts), and RNW never implemented
          // maintainVisibleContentPosition — the prop is silently dropped.
          // So on web the DOM holds every row (fine at tape scale), the
          // browser is the anchoring engine, and nothing ever re-measures.
          // Native keeps virtualization plus real mVCP.
          {...(WEB
            ? {
                disableVirtualization: true,
                initialNumToRender: Math.max(1, data.length),
                maxToRenderPerBatch: 1024,
                windowSize: 1001,
                CellRendererComponent: Cell,
                ListFooterComponent: <View style={{ height: 1, overflowAnchor: 'auto' } as any} />,
              }
            : { maintainVisibleContentPosition: { minIndexForVisible: 0 } })}
          onScrollToIndexFailed={({ index }) =>
            list.current?.scrollToOffset({ offset: index * 40, animated: false })
          }
          ListHeaderComponent={header ?? null}
          ListEmptyComponent={empty ?? null}
        />
      </View>
      {!ready && (
        <View style={s.loading} pointerEvents="none">
          <ActivityIndicator size="small" color={C.dim} />
        </View>
      )}
      {ready && follow && away && (
        <Pressable onPress={rejoin} style={({ pressed }) => [s.jump, pressed && { opacity: 0.7 }]}>
          <Text style={s.jumpText}>↓</Text>
        </Pressable>
      )}
    </View>
  )
})

const s = StyleSheet.create({
  flex: { flex: 1 },
  veil: { opacity: 0 },
  loading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jump: {
    position: 'absolute',
    left: '50%',
    transform: [{ translateX: -17 }],
    bottom: 14,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  jumpText: { color: C.accent, fontSize: 15, fontWeight: '600' },
})
