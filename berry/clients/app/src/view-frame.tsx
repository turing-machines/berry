import { createElement } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"
import { LIVE_VIEW_GRANTS } from "../../../server/wire.ts"
import { color } from "./theme.ts"

/**
 * THE LIVE VIEW FRAME: a running program's OWN interface, framed. The
 * two natures never mix — this is the live one: direct input here goes
 * straight to the program and BYPASSES the record by design, and the
 * bar says so out loud. Berry resolves the named route onto a dedicated live
 * origin, and the frame deliberately lacks `allow-same-origin` even there:
 * the process page cannot acquire ambient browser authority. The profile is named whole
 * (LIVE_VIEW_GRANTS), callers never assemble grants. The URL derives from the
 * standing process on every render, so a dead route never reaches this frame.
 */
/** THE LIVE BAR: the dot and the one line saying that input here goes to
 * the program and bypasses the record — every live surface wears it. */
export const LiveBar = ({ text }: { text: string }) => (
  <View style={styles.bar}>
    <View style={styles.liveDot} />
    <Text style={styles.barText} numberOfLines={1}>
      {text}
    </Text>
  </View>
)

/** The native glass has no live surface: the tile says so, the process runs on. */
export const LiveTile = ({ text }: { text: string }) => (
  <View style={styles.tile}>
    <Text style={styles.tileText}>{text}</Text>
  </View>
)

export const ViewFrame = ({ url, title }: { url: string; title: string }) => {
  if (Platform.OS !== "web") return <LiveTile text="live views run on the web glass — the process keeps running" />
  return (
    <View style={styles.host}>
      <LiveBar text="live — input goes to the program, not the record" />
      {createElement("iframe", {
        src: url,
        title,
        sandbox: LIVE_VIEW_GRANTS,
        style: { flex: 1, width: "100%", height: "100%", border: "none", background: color.surface },
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  host: { flex: 1, minHeight: 0, alignSelf: "stretch" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
    backgroundColor: color.panel,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.okDot },
  barText: { fontSize: 10, color: color.inkMuted, flexShrink: 1 },
  tile: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  tileText: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
})
