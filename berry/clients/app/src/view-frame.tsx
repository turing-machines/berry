import { createElement } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"
import { LIVE_VIEW_GRANTS } from "../../../server/wire.ts"
import { color } from "./theme.ts"

/**
 * THE LIVE VIEW FRAME: a running program's OWN interface, framed. The
 * two natures never mix — this is the live one: direct input here goes
 * straight to the program and BYPASSES the record by design, and the
 * bar says so out loud. The frame carries `allow-same-origin` because
 * the site is the program's own loopback origin — same-origin to
 * itself, which is how its backend serves it; the profile is named
 * whole (LIVE_VIEW_GRANTS), callers never assemble grants. The URL
 * arrives re-resolved from the live registry on every render, so a
 * dead process's historical address never reaches this frame.
 */
export const ViewFrame = ({ url, title }: { url: string; title: string }) => {
  if (Platform.OS !== "web") {
    return (
      <View style={styles.tile}>
        <Text style={styles.tileText}>live views run on the web glass — the process keeps running</Text>
      </View>
    )
  }
  return (
    <View style={styles.host}>
      <View style={styles.bar}>
        <View style={styles.liveDot} />
        <Text style={styles.barText} numberOfLines={1}>
          live — input goes to the program, not the record
        </Text>
      </View>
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
  barText: { fontSize: 10, color: color.inkMuted },
  tile: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  tileText: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
})
