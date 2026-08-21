import { createElement, useCallback, useEffect, useRef, useState } from "react"
import { PanResponder, Platform, StyleSheet, View } from "react-native"

import { documentOf } from "./dom.ts"
import { KEYBOARD_STEP_PX, resolveDrag, SPLITTER_HIT_WIDTH } from "./splitter.ts"
import { color } from "./theme.ts"

/**
 * THE SPLITTER: a draggable divider between a dock and the center.
 * Every rule a user feels lives in splitter.ts; this component owns
 * the platform. On web the drag rides pointer capture — the divider
 * keeps every pointer event until release, so the drag survives
 * leaving the hit area and crossing an iframe (a live page frame
 * once swallowed the drag mid-pull); the body cursor pins to
 * col-resize for the drag's whole life, because with capture the
 * hovered element no longer decides it. Double-tap resets to the
 * default width; arrow keys resize from the keyboard on a focused
 * divider (separator role). Native falls back to a PanResponder —
 * same resolution, no capture to manage.
 *
 * The dock stands on the TRAILING side (the aux dock is the client's one
 * dock): leftward motion grows it — the platform half turns pointer
 * motion into "toward growing the dock" before the pure logic sees it.
 */
type SplitterProps = {
  width: number
  container: number
  defaultWidth: number
  onWidth: (width: number) => void
  onClose: () => void
  label: string
}

const useDragApply = (props: SplitterProps) => {
  const widthRef = useRef(props.width)
  widthRef.current = props.width
  const containerRef = useRef(props.container)
  containerRef.current = props.container
  const { onClose, onWidth } = props
  const apply = useCallback(
    (startWidth: number, deltaTowardGrow: number) => {
      const resolved = resolveDrag(startWidth, deltaTowardGrow, containerRef.current)
      if (resolved.kind === "close") onClose()
      else onWidth(resolved.width)
    },
    [onClose, onWidth],
  )
  return { widthRef, apply }
}

/** The body cursor pins to col-resize for the drag's whole life — with
 * capture the hovered element no longer decides it. */
const bodyCursor = (held: boolean): void => {
  const doc = documentOf()
  if (doc === undefined) return
  doc.body.style.cursor = held ? "col-resize" : ""
  doc.body.style.userSelect = held ? "none" : ""
}

const WebSplitter = (props: SplitterProps) => {
  const [engaged, setEngaged] = useState(false)
  const { widthRef, apply } = useDragApply(props)
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | undefined>(undefined)

  const release = useCallback((pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return
    drag.current = undefined
    setEngaged(false)
    bodyCursor(false)
  }, [])

  // A snap-close unmounts the divider MID-DRAG — no pointerup ever
  // reaches it, and the body cursor once stayed col-resize forever.
  // Unmount releases whatever this divider held.
  useEffect(
    () => () => {
      if (drag.current !== undefined) bodyCursor(false)
    },
    [],
  )

  const onKeyDown = useCallback(
    (event: { key: string; preventDefault?: () => void }) => {
      const toward = event.key === "ArrowLeft" ? 1 : event.key === "ArrowRight" ? -1 : 0
      if (toward === 0) return
      event.preventDefault?.()
      apply(widthRef.current, toward * KEYBOARD_STEP_PX)
    },
    [apply, widthRef],
  )

  return createElement(
    "div",
    {
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": props.label,
      tabIndex: 0,
      onPointerDown: (event: PointerEvent & { currentTarget: HTMLElement }) => {
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: widthRef.current }
        event.currentTarget.setPointerCapture(event.pointerId)
        setEngaged(true)
        bodyCursor(true)
      },
      onPointerMove: (event: PointerEvent) => {
        if (drag.current === undefined || event.pointerId !== drag.current.pointerId) return
        apply(drag.current.startWidth, drag.current.startX - event.clientX)
      },
      onPointerUp: (event: PointerEvent) => release(event.pointerId),
      onPointerCancel: (event: PointerEvent) => release(event.pointerId),
      // The browser can revoke capture on its own (focus loss, element
      // churn) — the drag ends wherever the capture does.
      onLostPointerCapture: (event: PointerEvent) => release(event.pointerId),
      onDoubleClick: () => props.onWidth(props.defaultWidth),
      onKeyDown,
      style: {
        width: SPLITTER_HIT_WIDTH,
        flexShrink: 0,
        cursor: "col-resize",
        display: "flex",
        alignItems: "stretch",
        justifyContent: "center",
        touchAction: "none",
        outlineOffset: -2,
        background: "transparent",
      },
    },
    createElement("div", {
      style: {
        width: 1,
        background: engaged ? color.accent : color.border,
        transition: "background 120ms ease",
      },
    }),
  )
}

const NativeSplitter = (props: SplitterProps) => {
  const [engaged, setEngaged] = useState(false)
  const { widthRef, apply } = useDragApply(props)
  const dragFrom = useRef(props.width)
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dx) > 4,
      onPanResponderGrant: () => {
        dragFrom.current = widthRef.current
        setEngaged(true)
      },
      onPanResponderMove: (_event, gesture) => {
        apply(dragFrom.current, -gesture.dx)
      },
      onPanResponderRelease: () => setEngaged(false),
      onPanResponderTerminate: () => setEngaged(false),
    }),
  ).current

  return (
    <View style={styles.native} {...responder.panHandlers}>
      <View style={[styles.nativeLine, engaged && styles.nativeLineEngaged]} />
    </View>
  )
}

export const Splitter = (props: SplitterProps) => (Platform.OS === "web" ? <WebSplitter {...props} /> : <NativeSplitter {...props} />)

const styles = StyleSheet.create({
  native: { width: SPLITTER_HIT_WIDTH, alignItems: "center", justifyContent: "center" },
  nativeLine: { width: 1, height: "100%", backgroundColor: color.border },
  nativeLineEngaged: { backgroundColor: color.accent },
})
