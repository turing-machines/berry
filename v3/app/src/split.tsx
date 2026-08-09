import { useMemo, useRef, useState, type ReactNode } from "react"
import { PanResponder, Platform, StyleSheet, View } from "react-native"

import { remember, settings } from "./settings"

/**
 * The two-pane split with a draggable separator: chat keeps the left, the
 * screen pane takes the right. The fraction is glass-local state — no
 * machine truth lives here — and it is the glass's SETTING: the fraction
 * the user dragged to is remembered on release and restored on reload,
 * clamped on the way back in because a remembered number is a wish, not a
 * law.
 *
 * Two web facts shape the implementation. A live drag once died the moment
 * the cursor crossed the screen's iframe: an iframe is another document, so
 * the host stops seeing mousemove and the gesture freezes mid-air. A
 * full-bleed overlay mounted for the drag's duration keeps every event in
 * this document. And the geometry is measured as a DELTA from the grab
 * point, never as an absolute page coordinate: a coordinate origin that
 * disagrees with the layout box makes the first move jump or do nothing.
 */
const MIN_FRACTION = 0.22
const MAX_FRACTION = 0.72

const restoredFraction = (): number => {
  const saved = settings().split
  return typeof saved === "number" && Number.isFinite(saved)
    ? Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, saved))
    : 0.44
}

export const Split = ({ left, right }: { left: ReactNode; right?: ReactNode }) => {
  const [fraction, setFraction] = useState(restoredFraction)
  const [dragging, setDragging] = useState(false)
  const width = useRef(0)
  /** The live fraction, mirrored: the responder is built ONCE — rebuilding
   * it mid-gesture (a state dependency) drops the grab it was granted. */
  const current = useRef(fraction)
  /** The fraction at the grab: every move is measured against it. */
  const grabbed = useRef(fraction)

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          grabbed.current = current.current
          setDragging(true)
        },
        onPanResponderMove: (_event, gesture) => {
          if (width.current <= 0) return
          // Rightward travel shrinks the right pane; leftward grows it.
          const share = grabbed.current - gesture.dx / width.current
          const next = Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, share))
          current.current = next
          setFraction(next)
        },
        // The setting writes when the gesture ends, never per move: a drag
        // is one decision, not a hundred.
        onPanResponderRelease: () => {
          setDragging(false)
          remember({ split: current.current })
        },
        onPanResponderTerminate: () => {
          setDragging(false)
          remember({ split: current.current })
        },
      }),
    [],
  )

  return (
    <View
      style={styles.row}
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width
      }}
    >
      {/* The left column keeps its place in the tree whether or not a right
          pane stands beside it: moving it would remount the chat, and a
          fresh ScrollView starts at the top and animates to the tail — the
          scroll jump a live session reported when the screen opened. */}
      <View style={[styles.left, { flexGrow: right === undefined ? 1 : 1 - fraction }]}>{left}</View>
      {right !== undefined && (
        <>
          <View
            {...responder.panHandlers}
            style={[styles.separator, dragging && styles.separatorActive, WEB_COL_RESIZE]}
          >
            <View style={[styles.grip, dragging && styles.gripActive]} />
          </View>
          <View style={{ flexBasis: 0, flexGrow: fraction, flexShrink: 0 }}>{right}</View>
        </>
      )}
      {dragging && <View style={[styles.overlay, WEB_COL_RESIZE]} />}
    </View>
  )
}

/** Web-only cursor and selection guard; inert elsewhere. */
const WEB_COL_RESIZE = (Platform.OS === "web"
  ? { cursor: "col-resize", userSelect: "none" }
  : undefined) as object | undefined

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  left: { flexBasis: 0, flexShrink: 0, minWidth: 280 },
  separator: { width: 10, alignItems: "center", justifyContent: "center" },
  separatorActive: { backgroundColor: "#eaf1ff" },
  grip: { width: 4, borderRadius: 2, height: 48, backgroundColor: "#d3d9e2" },
  gripActive: { backgroundColor: "#1d6ef2" },
  /** Mounted only while dragging: it covers the screen's iframe so every
   * move stays in this document (an iframe would swallow them). */
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 10 },
})
