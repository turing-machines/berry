import { View } from "react-native"
import { BrowserPane } from "./browser-pane.tsx"
import { themedStyles } from "./theme"

/** A rectangle of the window, as the dock's browser slot reports its own. */
export type Slot = Readonly<{ x: number; y: number; width: number; height: number }>

/** The machine's browser pages, alive as long as the browsers are, whatever the dock shows. On the desktop a page
 * is a guest webview of this window: unmounting it destroys the page under the machine's hands, and the machine's
 * driver loses its target. So the pages live here, in one layer of the workspace, and the dock's Browser tab is
 * only the slot they are laid over. With no slot in view they keep the same size, unseen and untouchable, and
 * still painted, so the machine's snapshots and captures go on. Untouchable means beneath the workspace, not over it
 * with pointer events off: a page inside sets its own pointer events on, which the CSS lets through, and a
 * transparent page over the dock took every tap meant for the dock (desktop 2026-09-16). */
export const BrowserLayer = ({ server, slot, fallback }: Readonly<{ server: string; slot: Slot | undefined; fallback: Slot }>) => {
  const at = slot ?? fallback
  return (
    <View pointerEvents={slot === undefined ? "none" : "auto"} aria-hidden={slot === undefined}
      style={[styles.layer, { left: at.x, top: at.y, width: at.width, height: at.height }, slot === undefined && styles.unseen]}>
      <BrowserPane server={server} />
    </View>
  )
}

const styles = themedStyles(() => ({
  layer: { position: "absolute", zIndex: 5, overflow: "hidden" },
  unseen: { opacity: 0, zIndex: -1 },
}))
