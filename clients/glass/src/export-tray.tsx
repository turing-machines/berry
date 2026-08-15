import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import type { BerryApi, ClosureMeasure } from "../../packages/protocol/api"
import { formatSize } from "./entry"
import { color, font } from "../../packages/ui/theme"

/**
 * THE EXPORT TRAY (§10.6): the glass-side gathering of roots for ONE
 * multi-root bundle — a skill is often several standing entries (a
 * prompt tool and a code tool), and the door already serves any root
 * set as one closure. The tray is a selection, not a record: pure
 * glass state that dies with the line. The combined gauge is the
 * door's own `?measure` over exactly the gathered roots, so what the
 * tray states IS what the download weighs — and the number teaches
 * before anything leaves.
 */
const short = (id: string): string => id.slice("sha256:".length, "sha256:".length + 10)

export const ExportTray = ({
  api,
  roots,
  onRemove,
  onClear,
}: {
  api: BerryApi
  roots: readonly string[]
  onRemove: (root: string) => void
  onClear: () => void
}) => {
  const [gauge, setGauge] = useState<ClosureMeasure>()
  const [note, setNote] = useState<string>()

  useEffect(() => {
    let alive = true
    setGauge(undefined)
    setNote(undefined)
    if (roots.length === 0) return
    api
      .closureMeasure(roots)
      .then((measured) => {
        if (alive) setGauge(measured)
      })
      .catch((cause: unknown) => {
        if (alive) setNote(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [api, roots])

  if (roots.length === 0) return null
  return (
    <View style={styles.tray}>
      <View style={styles.line}>
        <Ionicons name="archive-outline" size={14} color={color.accent} />
        <Text style={styles.title}>{`Export · ${roots.length} ${roots.length === 1 ? "root" : "roots"}`}</Text>
        <Text style={styles.gauge} numberOfLines={1}>
          {gauge !== undefined
            ? `${gauge.blocks} ${gauge.blocks === 1 ? "block" : "blocks"} · ${formatSize(gauge.bytes)}`
            : note !== undefined
              ? `no measure · ${note}`
              : "measuring"}
        </Text>
        <Pressable
          accessibilityLabel="download export bundle"
          style={styles.download}
          onPress={() => void Linking.openURL(api.closureUrl(roots))}
        >
          <Ionicons name="download-outline" size={13} color={color.onAccent} />
          <Text style={styles.downloadText}>Download</Text>
        </Pressable>
        <Pressable accessibilityLabel="clear export" onPress={onClear} hitSlop={6}>
          <Ionicons name="close" size={14} color={color.inkMuted} />
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {roots.map((root) => (
          <Pressable key={root} accessibilityLabel={`remove root ${short(root)}`} style={styles.chip} onPress={() => onRemove(root)}>
            <Text style={styles.chipText}>{short(root)}</Text>
            <Ionicons name="close" size={11} color={color.inkMuted} />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  tray: {
    borderTopWidth: 1,
    borderTopColor: color.border,
    backgroundColor: color.surface,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 12, fontWeight: "600", color: color.ink },
  gauge: { flex: 1, fontFamily: font.mono, fontSize: 11, color: color.inkMuted },
  download: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: color.accent,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  downloadText: { color: color.onAccent, fontSize: 12, fontWeight: "600" },
  chips: { gap: 6 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  chipText: { fontFamily: font.mono, fontSize: 11, color: color.inkSecondary },
})
