import { Ionicons } from "@expo/vector-icons"
import { useCallback, useRef, useState, type ReactNode } from "react"
import { PanResponder, Pressable, StyleSheet, Text, View } from "react-native"

/**
 * THE SPLIT, and nothing else: one row holding the main surface and a
 * side panel, divided by a draggable splitter. The panel is a generic
 * dock — heads today, screens and whatever else tomorrow — so this
 * component knows nothing about its content: it owns the side (left or
 * right), the drag, the flip and the close, and renders what it is
 * given. Closed, it renders the main surface alone; the caller reopens
 * it from its own chrome.
 */
const MIN_FRACTION = 0.2
const MAX_FRACTION = 0.75

export type PanelSide = "left" | "right"

export const SplitView = ({
  side,
  onSide,
  open,
  onClose,
  title,
  panel,
  children,
}: {
  side: PanelSide
  onSide: (side: PanelSide) => void
  open: boolean
  onClose: () => void
  title: string
  panel: ReactNode
  children: ReactNode
}) => {
  const [fraction, setFraction] = useState(0.42)
  const width = useRef(0)
  const dragFrom = useRef(0.42)

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dx) > 4,
      onPanResponderGrant: () => {
        dragFrom.current = fractionRef.current
      },
      onPanResponderMove: (_event, gesture) => {
        if (width.current === 0) return
        const delta = gesture.dx / width.current
        const next = sideRef.current === "right" ? dragFrom.current - delta : dragFrom.current + delta
        setFraction(Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, next)))
      },
    }),
  ).current

  // The responder callbacks outlive renders; refs carry the live values.
  const fractionRef = useRef(fraction)
  fractionRef.current = fraction
  const sideRef = useRef(side)
  sideRef.current = side

  const onLayout = useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
    width.current = event.nativeEvent.layout.width
  }, [])

  if (!open) return <View style={styles.row}>{children}</View>

  const dock = (
    <View style={[styles.panel, { flexBasis: 0, flexGrow: fraction }]}>
      <View style={styles.panelHeader}>
        <Text style={styles.panelTitle} numberOfLines={1}>
          {title}
        </Text>
        <Pressable
          accessibilityLabel={side === "right" ? "move panel left" : "move panel right"}
          onPress={() => onSide(side === "right" ? "left" : "right")}
          hitSlop={8}
        >
          <Ionicons name={side === "right" ? "chevron-back-outline" : "chevron-forward-outline"} size={16} color="#5b6270" />
        </Pressable>
        <Pressable accessibilityLabel="close panel" onPress={onClose} hitSlop={8}>
          <Ionicons name="close-outline" size={18} color="#5b6270" />
        </Pressable>
      </View>
      <View style={styles.panelBody}>{panel}</View>
    </View>
  )
  const main = <View style={{ flexBasis: 0, flexGrow: 1 - fraction }}>{children}</View>
  const splitter = (
    <View style={styles.splitter} {...responder.panHandlers}>
      <View style={styles.splitterGrip} />
    </View>
  )

  return (
    <View style={styles.row} onLayout={onLayout}>
      {side === "right" ? main : dock}
      {splitter}
      {side === "right" ? dock : main}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  panel: { backgroundColor: "#f7f8fa" },
  panelHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e3e7ee",
  },
  panelTitle: { flex: 1, fontSize: 12, fontWeight: "600", color: "#5b6270", textTransform: "uppercase", letterSpacing: 0.6 },
  panelBody: { flex: 1 },
  splitter: {
    width: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#eef1f5",
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "#e3e7ee",
  },
  splitterGrip: { width: 2, height: 36, borderRadius: 1, backgroundColor: "#c6ccd6" },
})
