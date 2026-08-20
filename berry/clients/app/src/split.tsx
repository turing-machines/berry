import { useMemo, useRef, useState, type ReactNode } from "react"
import { PanResponder, Platform, StyleSheet, View } from "react-native"
import { remember, settings } from "./settings.ts"
import type { Palette } from "./theme.ts"

/**
 * A two-pane split with a draggable separator. The fraction is glass
 * state and a glass SETTING: remembered on release, restored on reload,
 * clamped on the way back in because a remembered number is a wish, not
 * a law. One component serves every separator — the setting name keys
 * whose fraction it is.
 *
 * Two web facts shape the implementation, both bought on a live legacy
 * session. A drag once died the moment the cursor crossed an iframe: an
 * iframe is another document, so the host stops seeing mousemove and the
 * gesture freezes mid-air — a full-bleed overlay mounted for the drag's
 * duration keeps every event in this document. And the geometry is a
 * DELTA from the grab point, never an absolute page coordinate: an
 * origin that disagrees with the layout box makes the first move jump.
 *
 * The left column keeps its place in the tree whether or not a right
 * pane stands beside it: moving it would remount its content, and a
 * remounted feed starts at the top — the scroll jump the legacy session
 * reported when its pane opened.
 */
export const Split = ({
  left,
  right,
  palette,
  setting,
  fallback,
  min,
  max,
  leftMin,
}: {
  left: ReactNode
  right?: ReactNode
  palette: Palette
  /** which remembered fraction this separator owns */
  setting: "sidebar" | "dock"
  /** the right pane's share when nothing is remembered */
  fallback: number
  min: number
  max: number
  /** the left pane never squeezes below this */
  leftMin: number
}) => {
  const clamp = (share: number): number => Math.min(max, Math.max(min, share))
  const [fraction, setFraction] = useState(() => {
    const saved = settings()[setting]
    return typeof saved === "number" && Number.isFinite(saved) ? clamp(saved) : fallback
  })
  const [dragging, setDragging] = useState(false)
  const width = useRef(0)
  /** The live fraction, mirrored: the responder is built ONCE — rebuilt
   * mid-gesture (a state dependency) it drops the grab it was granted. */
  const current = useRef(fraction)
  /** The fraction at the grab: every move is measured against it. */
  const grabbed = useRef(fraction)

  const release = (): void => {
    setDragging(false)
    remember(setting === "sidebar" ? { sidebar: current.current } : { dock: current.current })
  }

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
          // rightward travel shrinks the right pane; leftward grows it
          const next = clamp(grabbed.current - gesture.dx / width.current)
          current.current = next
          setFraction(next)
        },
        // the setting writes when the gesture ends, never per move: a
        // drag is one decision, not a hundred
        onPanResponderRelease: () => release(),
        onPanResponderTerminate: () => release(),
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
      <View style={[styles.left, { minWidth: leftMin, flexGrow: right === undefined ? 1 : 1 - fraction }]}>{left}</View>
      {right !== undefined && (
        <>
          <View {...responder.panHandlers} style={[styles.separator, dragging && { backgroundColor: palette.panel }, WEB_COL_RESIZE]}>
            <View style={[styles.grip, { backgroundColor: dragging ? palette.accent : palette.border }]} />
          </View>
          <View style={{ flexBasis: 0, flexGrow: fraction, flexShrink: 0 }}>{right}</View>
        </>
      )}
      {dragging && <View style={[styles.overlay, WEB_COL_RESIZE]} />}
    </View>
  )
}

/** Web-only cursor and selection guard; inert elsewhere. */
const WEB_COL_RESIZE = (Platform.OS === "web" ? { cursor: "col-resize", userSelect: "none" } : undefined) as object | undefined

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row", alignItems: "stretch" },
  left: { flexBasis: 0, flexShrink: 0 },
  separator: { width: 10, alignItems: "center", justifyContent: "center" },
  grip: { width: 4, borderRadius: 2, height: 48 },
  /** Mounted only while dragging: it covers any iframe below so every
   * move stays in this document (an iframe would swallow them). */
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 10 },
})
