import { useCallback, useEffect, useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"

import type { BerryApi, HeadEntry, ModelEntryView } from "../../packages/protocol/api"
import { color, font } from "../../packages/ui/theme"

/**
 * THE MODEL BAR (§10.22): one thin strip along the shell's floor
 * stating the center head's RESOLVED model — the machine's own fact
 * from /heads, never a glass-local mirror — and, on press, the
 * machine's catalog (/models) to pick from. A pick posts through the
 * one selection door; the head's very next pass rides it, and the
 * bar re-reads the index instead of echoing the choice locally. Live
 * models stay out of the menu: the bar selects the CHAT selection;
 * the call dial owns the live one (docs/LIVE.md).
 */
export type ModelBarProps = Readonly<{
  api: BerryApi
  head: string
  heads: readonly HeadEntry[] | undefined
  /** The index's deliberate re-read — a selection is not announced on
   * the notice wire, so the gesture asks the machine again NOW. */
  onChanged: () => void
}>

export const ModelBar = ({ api, head, heads, onChanged }: ModelBarProps) => {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<readonly ModelEntryView[]>()
  const [notice, setNotice] = useState<string>()
  const current = heads?.find((entry) => entry.name === head)?.model

  // The menu lists the machine's catalog — fetched when the menu
  // opens, so a freshly mounted provider appears without a reload.
  useEffect(() => {
    if (!open) return
    let alive = true
    api
      .models()
      .then((page) => {
        if (alive) setCatalog(page.models.filter((entry) => entry.card?.live !== true))
      })
      .catch((cause: unknown) => {
        if (alive) setNotice(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [open, api])

  const pick = useCallback(
    (entry: ModelEntryView) => {
      setOpen(false)
      setNotice(undefined)
      api
        .setModel(head, { model: { provider: entry.provider, model: entry.model } })
        .then(() => onChanged())
        .catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : String(cause)))
    },
    [api, head, onChanged],
  )

  const picked = (entry: ModelEntryView): boolean => current !== undefined && current.provider === entry.provider && current.model === entry.model

  return (
    <View style={styles.floor}>
      {open && (
        <>
          <Pressable accessibilityLabel="dismiss model menu" style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={styles.menu}>
            <ScrollView style={styles.menuScroll} contentContainerStyle={styles.menuBody}>
              {catalog === undefined && notice === undefined && <Text style={styles.menuNote}>loading the catalog…</Text>}
              {catalog !== undefined && catalog.length === 0 && <Text style={styles.menuNote}>the machine offers no catalog</Text>}
              {(catalog ?? []).map((entry) => (
                <Pressable
                  key={`${entry.provider}/${entry.model}`}
                  role="button"
                  accessibilityLabel={`use ${entry.model}`}
                  style={({ pressed }) => [styles.row, pressed && styles.rowHover]}
                  onPress={() => pick(entry)}
                >
                  <View style={styles.rowMain}>
                    <Text style={[styles.rowName, picked(entry) && styles.rowNamePicked]} numberOfLines={1}>
                      {entry.card?.label ?? entry.model}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {/* §10.22: the row states the card's facts — the picker is
                          where a WHETHER answers a human; an absent fact shows
                          nothing, never a guess. */}
                      {entry.provider}
                      {entry.card?.contextWindow !== undefined ? ` · ${Math.round(entry.card.contextWindow / 1000)}k` : ""}
                      {entry.card?.reasoning !== undefined ? " · reasoning" : ""}
                      {entry.card?.modalities?.some((held) => held.startsWith("image/")) === true ? " · vision" : ""}
                      {entry.card?.outputModalities?.some((held) => held.startsWith("audio/")) === true ? " · voice" : ""}
                      {entry.card?.parallelCalls === true ? " · parallel calls" : ""}
                    </Text>
                  </View>
                  {picked(entry) && <Ionicons name="checkmark" size={14} color={color.accent} />}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </>
      )}
      <View style={styles.bar}>
        <Pressable role="button" accessibilityLabel="pick the model" style={styles.currentPress} onPress={() => setOpen((prior) => !prior)} hitSlop={6}>
          <Ionicons name="hardware-chip-outline" size={12} color={open ? color.accent : color.inkMuted} />
          <Text style={[styles.current, open && styles.currentOpen]} numberOfLines={1}>
            {current === undefined ? "model…" : `${current.provider} · ${current.model}`}
          </Text>
          <Ionicons name={open ? "chevron-down" : "chevron-up"} size={11} color={color.inkMuted} />
        </Pressable>
        {notice !== undefined && (
          <Pressable accessibilityLabel="dismiss" style={styles.noticePress} onPress={() => setNotice(undefined)}>
            <Text style={styles.notice} numberOfLines={1}>
              {notice}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  floor: { position: "relative" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 3,
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderTopColor: color.border,
    minHeight: 24,
  },
  currentPress: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 },
  current: { fontSize: 11, color: color.inkSecondary, ...(Platform.OS === "web" ? { fontFamily: font.mono } : {}) },
  currentOpen: { color: color.accent },
  noticePress: { flexShrink: 1, minWidth: 0 },
  notice: { fontSize: 11, color: color.noticeText },
  backdrop: { position: "absolute", left: -4000, right: -4000, top: -4000, bottom: 0 },
  menu: {
    position: "absolute",
    bottom: "100%",
    left: 8,
    marginBottom: 6,
    minWidth: 300,
    maxWidth: 420,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 10,
    boxShadow: `0 6px 20px ${color.shadow}`,
    overflow: "hidden",
  },
  menuScroll: { maxHeight: 320 },
  menuBody: { paddingVertical: 4 },
  menuNote: { fontSize: 12, color: color.inkMuted, paddingHorizontal: 12, paddingVertical: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  rowHover: { backgroundColor: color.fill },
  rowMain: { flex: 1, minWidth: 0 },
  rowName: { fontSize: 12.5, color: color.ink },
  rowNamePicked: { color: color.accent, fontWeight: "600" },
  rowMeta: { fontSize: 10.5, color: color.inkMuted, marginTop: 1 },
})
