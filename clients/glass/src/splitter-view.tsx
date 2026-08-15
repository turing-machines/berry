import { createElement, useCallback, useEffect, useRef, useState } from "react"
import { PanResponder, Platform, StyleSheet, View } from "react-native"

import { KEYBOARD_STEP_PX, resolveDrag, SPLITTER_HIT_WIDTH } from "./splitter"
import { color } from "../../packages/ui/theme"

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
 * `dock` names which side of the divider the dock stands on, so the
 * platform half resolves pointer direction into "toward growing the
 * dock" before the pure logic sees it.
 */
type SplitterProps = {
  dock: "before" | "after"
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
  const growRef = useRef(props.dock === "before" ? 1 : -1)
  growRef.current = props.dock === "before" ? 1 : -1
  const { onClose, onWidth } = props
  const apply = useCallback(
    (startWidth: number, deltaTowardGrow: number) => {
      const resolved = resolveDrag(startWidth, deltaTowardGrow, containerRef.current)
      if (resolved.kind === "close") onClose()
      else onWidth(resolved.width)
    },
    [onClose, onWidth],
  )
  return { widthRef, growRef, apply }
}

const releaseBodyCursor = (): void => {
  const doc = (globalThis as { document?: Document }).document
  if (doc === undefined) return
  doc.body.style.cursor = ""
  doc.body.style.userSelect = ""
}

const holdBodyCursor = (): void => {
  const doc = (globalThis as { document?: Document }).document
  if (doc === undefined) return
  doc.body.style.cursor = "col-resize"
  doc.body.style.userSelect = "none"
}

const WebSplitter = (props: SplitterProps) => {
  const [engaged, setEngaged] = useState(false)
  const { widthRef, growRef, apply } = useDragApply(props)
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | undefined>(undefined)

  const release = useCallback((pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return
    drag.current = undefined
    setEngaged(false)
    releaseBodyCursor()
  }, [])

  // A snap-close unmounts the divider MID-DRAG — no pointerup ever
  // reaches it, and the body cursor once stayed col-resize forever.
  // Unmount releases whatever this divider held.
  useEffect(
    () => () => {
      if (drag.current !== undefined) releaseBodyCursor()
    },
    [],
  )

  const onKeyDown = useCallback(
    (event: { key: string; preventDefault?: () => void }) => {
      const toward = event.key === "ArrowRight" ? growRef.current : event.key === "ArrowLeft" ? -growRef.current : 0
      if (toward === 0) return
      event.preventDefault?.()
      apply(widthRef.current, toward * KEYBOARD_STEP_PX)
    },
    [apply, growRef, widthRef],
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
        holdBodyCursor()
      },
      onPointerMove: (event: PointerEvent) => {
        if (drag.current === undefined || event.pointerId !== drag.current.pointerId) return
        apply(drag.current.startWidth, (event.clientX - drag.current.startX) * growRef.current)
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
  const { widthRef, growRef, apply } = useDragApply(props)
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
        apply(dragFrom.current, gesture.dx * growRef.current)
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
