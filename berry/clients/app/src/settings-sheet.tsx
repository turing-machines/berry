import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Modal, Pressable, Text, TextInput, View } from "react-native"
import { color, font, themedStyles } from "./theme"
import type { UiState } from "./ui-state.ts"

const choices: readonly Readonly<{ value: UiState["theme"]; label: string }>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]

export const SettingsSheet = ({ theme, server, onTheme, onServer, onClose }: Readonly<{
  theme: UiState["theme"]
  server: string
  onTheme(theme: UiState["theme"]): void
  onServer?(server: string): void
  onClose(): void
}>) => {
  const [draft, setDraft] = useState(server)
  const commit = (): void => onServer?.(draft.trim())
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Dismiss settings" style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => undefined}>
          <View style={styles.head}>
            <Text style={styles.title}>Settings</Text>
            <Pressable accessibilityLabel="Close settings" onPress={onClose} hitSlop={8}><Ionicons name="close" size={18} color={color.inkSecondary} /></Pressable>
          </View>
          <Text style={styles.section}>APPEARANCE</Text>
          <View style={styles.row}>
            <Text style={styles.label}>Theme</Text>
            <View style={styles.modes}>
              {choices.map((choice) => (
                <Pressable key={choice.value} onPress={() => onTheme(choice.value)} style={[styles.mode, theme === choice.value && styles.modeOn]}>
                  <Text style={[styles.modeText, theme === choice.value && styles.modeTextOn]}>{choice.label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          {onServer && <><Text style={styles.section}>MACHINE</Text>
          <View style={styles.row}>
            <Text style={styles.label}>Address</Text>
            <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={commit} onBlur={commit} autoCapitalize="none" autoCorrect={false} style={styles.input} />
          </View></>}
        </Pressable>
      </Pressable>
    </Modal>
  )
}

const styles = themedStyles(() => ({
  backdrop: { flex: 1, backgroundColor: color.scrim, alignItems: "center", justifyContent: "center", padding: 20 },
  card: { width: "100%", maxWidth: 480, backgroundColor: color.surface, borderRadius: 14, borderWidth: 1, borderColor: color.border, padding: 16, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { color: color.ink, fontSize: 15, fontWeight: "700" },
  section: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.8, paddingTop: 6 },
  row: { minHeight: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  label: { color: color.ink, fontSize: 13 },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4 },
  modeOn: { backgroundColor: color.surface },
  modeText: { color: color.inkSecondary, fontSize: 12 },
  modeTextOn: { color: color.ink, fontWeight: "600" },
  input: { flex: 1, color: color.ink, backgroundColor: color.fill, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, fontFamily: font.mono, fontSize: 12 },
}))
