import { useEffect, useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import type { Palette, ThemeChoice } from "./theme.ts"
import { THEME_CHOICES } from "./theme.ts"

/**
 * THE GLASS SETTINGS DIALOG: one overlay in the legacy's pattern — a
 * card over a dimmed backdrop, Escape and the free area close it. What
 * lives here is the GLASS's shape alone (the theme, the machine's
 * address); the machine's own truth stays in the register panel — the
 * two never mix surfaces.
 */
export const SettingsDialog = ({
  palette,
  theme,
  onTheme,
  serverUrl,
  onServerUrl,
  onClose,
}: {
  palette: Palette
  theme: ThemeChoice
  onTheme: (choice: ThemeChoice) => void
  serverUrl: string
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

  const commitUrl = (): void => onServerUrl(urlDraft.trim())

  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill as object} onPress={onClose} accessibilityLabel="Close settings" />
      <View style={[styles.card, { backgroundColor: palette.bg, borderColor: palette.border }]}>
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: palette.text }]}>glass settings</Text>
          <Pressable accessibilityLabel="Close settings" onPress={onClose} hitSlop={6}>
            <Text style={{ color: palette.dim, fontSize: 16 }}>✕</Text>
          </Pressable>
        </View>

        <Text style={[styles.label, { color: palette.dim }]}>theme</Text>
        <View style={[styles.toggle, { backgroundColor: palette.panel, borderColor: palette.border }]}>
          {THEME_CHOICES.map((choice) => (
            <Pressable
              key={choice}
              accessibilityLabel={`Theme ${choice}`}
              onPress={() => onTheme(choice)}
              style={[styles.option, theme === choice && { backgroundColor: palette.bg }]}
            >
              <Text style={{ color: theme === choice ? palette.text : palette.dim, fontSize: 13 }}>{choice}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={[styles.label, { color: palette.dim }]}>server</Text>
        <TextInput
          value={urlDraft}
          onChangeText={setUrlDraft}
          onSubmitEditing={commitUrl}
          onBlur={commitUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://localhost:8787"
          placeholderTextColor={palette.dim}
          style={[styles.url, { color: palette.text, backgroundColor: palette.panel, borderColor: palette.border }]}
        />

        <Text style={[styles.hint, { color: palette.dim }]}>
          settings shape this glass alone — no machine truth lives here
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  backdrop: { ...(StyleSheet.absoluteFill as object), backgroundColor: "#00000066", zIndex: 50, alignItems: "center", justifyContent: "center" },
  card: { width: "100%", maxWidth: 380, borderWidth: 1, borderRadius: 14, padding: 16, gap: 8, margin: 16 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  title: { fontSize: 15, fontWeight: "600" },
  label: { fontSize: 11, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5, marginTop: 6 },
  toggle: { flexDirection: "row", borderWidth: 1, borderRadius: 10, padding: 2, gap: 2, alignSelf: "flex-start" },
  option: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8 },
  url: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13 },
  hint: { fontSize: 11, marginTop: 6 },
})
