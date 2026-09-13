import { createElement, useCallback, useEffect, useRef, useState } from "react"
import { PanResponder, Platform, View } from "react-native"
import { documentOf } from "./dom.ts"
import { color, themedStyles } from "./theme"
import { KEYBOARD_STEP_PX, resolveDrag, SPLITTER_HIT_WIDTH } from "./splitter.ts"

type SplitterProps = Readonly<{
  width: number
  container: number
  defaultWidth: number
  onWidth(width: number): void
  onClose(): void
  label: string
}>

const useApply = (props: SplitterProps) => {
  const width = useRef(props.width)
  const container = useRef(props.container)
  width.current = props.width
  container.current = props.container
  const apply = useCallback((start: number, delta: number) => {
    const resolved = resolveDrag(start, delta, container.current)
    if (resolved.kind === "close") props.onClose()
    else props.onWidth(resolved.width)
  }, [props.onClose, props.onWidth])
  return { width, apply }
}

const bodyCursor = (held: boolean): void => {
  const document = documentOf()
  if (document === undefined) return
  document.body.style.cursor = held ? "col-resize" : ""
  document.body.style.userSelect = held ? "none" : ""
}

const WebSplitter = (props: SplitterProps) => {
  const [engaged, setEngaged] = useState(false)
  const { width, apply } = useApply(props)
  const drag = useRef<Readonly<{ pointer: number; x: number; width: number }> | undefined>(undefined)
  const release = useCallback((pointer: number) => {
    if (drag.current?.pointer !== pointer) return
    drag.current = undefined
    setEngaged(false)
    bodyCursor(false)
  }, [])
  useEffect(() => () => bodyCursor(false), [])
  return createElement("div", {
    role: "separator",
    "aria-label": props.label,
    "aria-orientation": "vertical",
    tabIndex: 0,
    onPointerDown: (event: PointerEvent & { currentTarget: HTMLElement }) => {
      drag.current = { pointer: event.pointerId, x: event.clientX, width: width.current }
      event.currentTarget.setPointerCapture(event.pointerId)
      setEngaged(true)
      bodyCursor(true)
    },
    onPointerMove: (event: PointerEvent) => {
      const held = drag.current
      if (held !== undefined && held.pointer === event.pointerId) apply(held.width, held.x - event.clientX)
    },
    onPointerUp: (event: PointerEvent) => release(event.pointerId),
    onPointerCancel: (event: PointerEvent) => release(event.pointerId),
    onLostPointerCapture: (event: PointerEvent) => release(event.pointerId),
    onDoubleClick: () => props.onWidth(props.defaultWidth),
    onKeyDown: (event: KeyboardEvent) => {
      const delta = event.key === "ArrowLeft" ? KEYBOARD_STEP_PX : event.key === "ArrowRight" ? -KEYBOARD_STEP_PX : 0
      if (delta === 0) return
      event.preventDefault()
      apply(width.current, delta)
    },
    style: { width: SPLITTER_HIT_WIDTH, flexShrink: 0, cursor: "col-resize", display: "flex", justifyContent: "center", outlineOffset: -2, touchAction: "none" },
  }, createElement("div", { style: { width: 1, background: engaged ? color.accent : color.border } }))
}

const NativeSplitter = (props: SplitterProps) => {
  const { width, apply } = useApply(props)
  const start = useRef(props.width)
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dx) > 4,
    onPanResponderGrant: () => { start.current = width.current },
    onPanResponderMove: (_event, gesture) => apply(start.current, -gesture.dx),
  })).current
  return <View style={styles.native} {...responder.panHandlers}><View style={styles.line} /></View>
}

export const Splitter = (props: SplitterProps) => Platform.OS === "web" ? <WebSplitter {...props} /> : <NativeSplitter {...props} />

const styles = themedStyles(() => ({
  native: { width: SPLITTER_HIT_WIDTH, alignItems: "center", justifyContent: "center" },
  line: { width: 1, height: "100%", backgroundColor: color.border },
}))
