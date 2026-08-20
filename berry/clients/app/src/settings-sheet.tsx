import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native"

import { color, font } from "./theme.ts"
import type { UiState } from "./ui-state.ts"

/**
 * THE SETTINGS SHEET: one home for every preference — a centered
 * modal card (⌘, and the gear open it, Escape and the backdrop close
 * it), sections growing as settings arrive. Appearance pins a sky or
 * follows the system; the machine's address states itself read-only —
 * it is composition's fact, not a preference. All of it is glass-local
 * memory (ui-state.ts): the machine records none of it.
 */
type ThemeSetting = UiState["theme"]

const THEME_CHOICES: readonly Readonly<{ value: ThemeSetting; label: string }>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]

export const SettingsSheet = ({
  theme,
  onTheme,
  serverUrl,
  onServerUrl,
  onClose,
}: {
  theme: ThemeSetting
  onTheme: (theme: ThemeSetting) => void
  serverUrl: string
  /** Our one deviation from the legacy sheet: this glass may aim at
   * any machine, so the address is a preference here, not
   * composition's fact. */
  onServerUrl: (url: string) => void
  onClose: () => void
}) => {
  const [urlDraft, setUrlDraft] = useState(serverUrl)
  useEffect(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose()
    }
    doc.addEventListener("keydown", onKey)
    return () => doc.removeEventListener("keydown", onKey)
  }, [onClose])

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="dismiss settings" style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => undefined}>
          <View style={styles.head}>
            <Text style={styles.title}>Settings</Text>
            <Pressable accessibilityLabel="close settings" onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={18} color={color.inkSecondary} />
            </Pressable>
          </View>

          <Text style={styles.section}>APPEARANCE</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Theme</Text>
            <View style={styles.modes}>
              {THEME_CHOICES.map((choice) => (
                <Pressable
                  key={choice.value}
                  accessibilityLabel={`theme ${choice.label}`}
                  style={[styles.mode, theme === choice.value && styles.modeOn]}
                  onPress={() => onTheme(choice.value)}
                >
                  <Text style={[styles.modeText, theme === choice.value && styles.modeTextOn]}>{choice.label}</Text>
                </Pressable>
              ))}
            </View>
          </View>

          <Text style={styles.section}>MACHINE</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Address</Text>
            <TextInput
              value={urlDraft}
              onChangeText={setUrlDraft}
              onSubmitEditing={() => onServerUrl(urlDraft.trim())}
              onBlur={() => onServerUrl(urlDraft.trim())}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="http://localhost:8787"
              placeholderTextColor={color.inkFaint}
              style={styles.rowInput}
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: color.scrim, alignItems: "center", justifyContent: "center", padding: 20 },
  card: {
    width: "100%",
    maxWidth: 480,
    backgroundColor: color.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.border,
    padding: 16,
    gap: 10,
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 15, fontWeight: "700", color: color.ink },
  section: { fontSize: 11, fontWeight: "600", color: color.inkSection, letterSpacing: 0.8, paddingTop: 6 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: 32 },
  rowLabel: { fontSize: 13, color: color.ink },
  rowValue: { fontSize: 12, color: color.inkMuted, fontFamily: font.mono, flexShrink: 1 },
  rowInput: {
    flex: 1,
    fontSize: 12,
    color: color.ink,
    fontFamily: font.mono,
    backgroundColor: color.fill,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4 },
  modeOn: { backgroundColor: color.surface },
  modeText: { fontSize: 12, color: color.inkSecondary },
  modeTextOn: { color: color.ink, fontWeight: "600" },
})
