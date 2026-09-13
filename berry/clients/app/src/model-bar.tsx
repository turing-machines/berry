import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { color, font, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

export const ModelBar = ({ machine }: Readonly<{ machine: MachineHandle }>) => {
  const [open, setOpen] = useState(false)
  const selectable = machine.models.length > 0
  return (
    <View style={styles.floor}>
      {open && (
        <>
          <Pressable accessibilityLabel="Dismiss model menu" style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={styles.menu}>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.menuBody}>
              {machine.models.map((name) => (
                <Pressable key={name} accessibilityLabel={`Use ${name}`} onPress={() => {
                  setOpen(false)
                  if (name !== machine.currentModel) void machine.selectModel(name)
                }} style={({ pressed }) => [styles.model, pressed && styles.hover]}>
                  <Text style={[styles.modelName, name === machine.currentModel && styles.selected]} numberOfLines={1}>{name}</Text>
                  {name === machine.currentModel && <Ionicons name="checkmark" size={14} color={color.accent} />}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </>
      )}
      <View style={styles.bar}>
        <Pressable accessibilityLabel="Pick model" disabled={!selectable} onPress={() => setOpen((held) => !held)} style={styles.current} hitSlop={6}>
          <Ionicons name="sparkles-outline" size={12} color={open ? color.accent : color.inkMuted} />
          <Text style={[styles.currentText, open && styles.selected]} numberOfLines={1}>{machine.currentModel ?? "model unavailable"}</Text>
          {selectable && <Ionicons name={open ? "chevron-down" : "chevron-up"} size={11} color={color.inkMuted} />}
        </Pressable>
        <Text style={styles.status}>{machine.live ? "connected" : "offline"}</Text>
      </View>
    </View>
  )
}

const styles = themedStyles(() => ({
  floor: { position: "relative" },
  bar: { minHeight: 24, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 3, backgroundColor: color.surface, borderTopWidth: 1, borderTopColor: color.border },
  current: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 },
  currentText: { color: color.inkSecondary, fontFamily: font.mono, fontSize: 11 },
  status: { marginLeft: "auto", color: color.inkMuted, fontSize: 10 },
  selected: { color: color.accent, fontWeight: "600" },
  backdrop: { position: "absolute", left: -4000, right: -4000, top: -4000, bottom: 0 },
  menu: { position: "absolute", bottom: "100%", left: 8, marginBottom: 6, minWidth: 300, maxWidth: 420, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, borderRadius: 10, boxShadow: `0 6px 20px ${color.shadow}`, overflow: "hidden" },
  scroll: { maxHeight: 320 },
  menuBody: { paddingVertical: 4 },
  model: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 7 },
  hover: { backgroundColor: color.fill },
  modelName: { flex: 1, color: color.ink, fontSize: 12.5 },
}))
