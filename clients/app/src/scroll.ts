import { useLayoutEffect, useRef, useState } from 'react'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native'

// One follow policy for growing feeds. Content/layout changes must not be
// mistaken for a user leaving the end; only scroll movement changes that intent.
export function useAutoScroll(identity?: string) {
  const ref = useRef<ScrollView>(null)
  const following = useRef(true), position = useRef(0)
  const size = useRef({content: 0, viewport: 0})
  const frame = useRef<number | undefined>(undefined)
  const [atBottom, setAtBottom] = useState(true)
  const resize = () => {
    if (!following.current || frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      if (following.current) {
        // Remember our own movement before a throttled scroll event arrives,
        // so an immediate upward gesture compares against the actual end.
        position.current = Math.max(0, size.current.content - size.current.viewport)
        ref.current?.scrollToEnd({animated: false})
      }
    })
  }
  const scrollToEnd = () => {
    following.current = true
    setAtBottom(true)
    resize()
  }
  useLayoutEffect(() => {
    position.current = 0
    scrollToEnd()
    return () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current)
      frame.current = undefined
    }
  }, [identity])
  const onScroll = ({nativeEvent: {contentOffset, contentSize, layoutMeasurement}}: NativeSyntheticEvent<NativeScrollEvent>) => {
    const atEnd = contentSize.height - layoutMeasurement.height - contentOffset.y <= 2
    // A growing message may emit an event at the unchanged offset before its
    // resize callback. Preserve follow intent in that case. Scrolling upward
    // cancels even an already scheduled follow, including during streaming.
    if (atEnd || contentOffset.y < position.current - 2 || !following.current) {
      following.current = atEnd
      setAtBottom(atEnd)
    }
    position.current = contentOffset.y
  }
  return {atBottom, scrollToEnd, scroll: {ref, onScroll, scrollEventThrottle: 1,
    onContentSizeChange: (_width: number, height: number) => {size.current.content = height; resize()},
    onLayout: (event: LayoutChangeEvent) => {size.current.viewport = event.nativeEvent.layout.height; resize()},
  }}
}
