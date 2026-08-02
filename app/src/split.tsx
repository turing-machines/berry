import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Dimensions, PanResponder, Platform, StyleSheet, View } from 'react-native'

import { C } from './theme'

/**
 * The draggable two-pane split — ONE mechanism for every pair of panes:
 * the chat beside its screen, the tape list beside its drawer. The drag is
 * state INSIDE this component: a mousemove re-renders only the split's own
 * frame, and the pane elements — created by the parent, unchanged between
 * moves — bail out by identity. Owning the ratio in the page component
 * (the whole app re-rendering per dragged pixel) is how the drag came to
 * lag the cursor. Bounds are PIXELS of the measured container, never
 * fractions of the window: a fraction floor forbids a narrow panel on a
 * wide screen for no reason, and a window-derived width inside a narrower
 * container walks the handle off the cursor entirely. The remembered
 * shape stays a fraction, so it survives reloads and resizes alike.
 */

const MIN_SIDE = 240
const MIN_MAIN = 320

export function Split({
  storageKey,
  initial = 0.5,
  side,
  style,
  children,
}: {
  /** Where the split fraction survives reloads. */
  storageKey: string
  /** The side pane's share of the container when nothing is remembered. */
  initial?: number
  /** The right pane; null renders the main pane alone, full width. */
  side: ReactNode
  style?: object | Array<object | false | undefined>
  children: ReactNode
}) {
  // The container is measured, not assumed: the split may live anywhere.
  const [cw, setCw] = useState(() => Dimensions.get('window').width)
  const [ratio, setRatio] = useState(() => {
    const v = Number((globalThis as any).localStorage?.getItem(storageKey))
    return Number.isFinite(v) && v > 0 && v < 1 ? v : initial
  })
  const [dragging, setDragging] = useState(false)

  const clamp = (w: number, c: number) =>
    Math.min(Math.max(w, MIN_SIDE), Math.max(c - MIN_MAIN, MIN_SIDE))
  const width = Math.round(clamp(cw * ratio, cw))

  const startW = useRef(0)
  const widthRef = useRef(width)
  widthRef.current = width
  const cwRef = useRef(cw)
  cwRef.current = cw
  const ratioRef = useRef(ratio)
  ratioRef.current = ratio

  // Width moves by the drag delta from the grab point — absolute
  // coordinates are unreliable on web — and the responder is never given
  // up mid-drag.
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          startW.current = widthRef.current
          setDragging(true)
        },
        onPanResponderMove: (_e, g) => {
          const c = cwRef.current
          if (c) setRatio(clamp(startW.current - g.dx, c) / c)
        },
        onPanResponderRelease: () => {
          setDragging(false)
          ;(globalThis as any).localStorage?.setItem(storageKey, String(ratioRef.current))
        },
        onPanResponderTerminate: () => setDragging(false),
      }),
    [storageKey],
  )

  return (
    <View
      style={[st.row, ...(Array.isArray(style) ? style : [style])]}
      onLayout={(e) => setCw(e.nativeEvent.layout.width)}
    >
      <View style={st.main}>{children}</View>
      {side != null && (
        <>
          <View style={st.handle} {...pan.panHandlers}>
            <View style={st.bar} />
          </View>
          <View style={{ width }}>{side}</View>
        </>
      )}
      {/* While dragging, a shield keeps mouse events out of iframes and
          presses out of the panes — the responder already owns the gesture. */}
      {dragging && <View style={st.shield} />}
    </View>
  )
}

const st = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, minWidth: 0 },
  handle: {
    width: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: C.bg,
    ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
  },
  bar: { width: 2, borderRadius: 1, height: '100%', backgroundColor: C.border },
  shield: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
  },
})
