import { useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"

import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/**
 * THE MODEL BAR, the legacy's floor: one thin strip along the shell's
 * bottom stating the RESOLVED model — the machine's own fact from the
 * trace, never a client-local mirror — and, on press, the machine's
 * catalog (the `models` tree standing on the tape) to pick from. A
 * pick asks the machine to bind (`bind model models/<name>`): the
 * operator's words, the machine's own act, the trace records it — and
 * the bar re-reads the page instead of echoing the choice locally.
 */
export const ModelBar = ({ machine }: { machine: MachineHandle }) => {
  const [open, setOpen] = useState(false)
  const current = machine.currentModel

  return (
    <View style={styles.floor}>
      {open && (
        <>
          <Pressable accessibilityLabel="dismiss model menu" style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={styles.menu}>
            <ScrollView style={styles.menuScroll} contentContainerStyle={styles.menuBody}>
              {machine.models.length === 0 && <Text style={styles.menuNote}>the machine offers no catalog</Text>}
              {machine.models.map((name) => (
                <Pressable
                  key={name}
                  role="button"
                  accessibilityLabel={`use ${name}`}
                  style={({ pressed }) => [styles.row, pressed && styles.rowHover]}
                  onPress={() => {
                    setOpen(false)
                    if (name !== current) machine.pickModel(name)
                  }}
                >
                  <Text style={[styles.rowName, name === current && styles.rowNamePicked]} numberOfLines={1}>
                    {name}
                  </Text>
                  {name === current && <Ionicons name="checkmark" size={14} color={color.accent} />}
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
            {current}
          </Text>
          <Ionicons name={open ? "chevron-down" : "chevron-up"} size={11} color={color.inkMuted} />
        </Pressable>
        {machine.lastFault !== undefined && (
          <Text style={styles.notification} numberOfLines={1}>
            {machine.lastFault}
          </Text>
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
  notification: { fontSize: 11, color: color.noticeText, flexShrink: 1 },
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
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6 },
  rowHover: { backgroundColor: color.fill },
  rowName: { flex: 1, fontSize: 12.5, color: color.ink },
  rowNamePicked: { color: color.accent, fontWeight: "600" },
})
