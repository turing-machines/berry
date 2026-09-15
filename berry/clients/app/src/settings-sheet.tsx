import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { notifier } from "./notify"
import { color, font, themedStyles } from "./theme"
import type { UiState } from "./ui-state.ts"
import { DesktopUpdates } from "./desktop-updates.tsx"

const choices: readonly Readonly<{ value: UiState["theme"]; label: string }>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]

export const SettingsSheet = ({ theme, server, mediaInDock, notify, models, currentModel, onTheme, onMediaInDock, onNotify, onServer, onClose, onReset, onAccount, onSelectModel, onDetails, onResume }: Readonly<{
  theme: UiState["theme"]
  server: string
  mediaInDock: boolean
  notify: boolean
  models: readonly string[]
  currentModel: string | null
  onTheme(theme: UiState["theme"]): void
  onMediaInDock(value: boolean): void
  onNotify(value: boolean): void
  onServer?(server: string): void
  onClose(): void
  onReset?(): Promise<void>
  /** Account, plan and billing live on their own page; this is the door to it. */
  onAccount?(): void
  onSelectModel(name: string): void
  onDetails(): void
  onResume?(): void
}>) => {
  const [advanced, setAdvanced] = useState(false)
  const [draft, setDraft] = useState(server)
  const [confirm, setConfirm] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [failure, setFailure] = useState<string>()
  const close = (): void => { if (!resetting) onClose() }
  const reset = async (): Promise<void> => {
    if (resetting || !onReset) return
    setResetting(true)
    setFailure(undefined)
    try { await onReset(); onClose() }
    catch (error) { setFailure(error instanceof Error ? error.message : "Could not reset this machine. Please try again.") }
    finally { setResetting(false) }
  }
  const commit = (): void => onServer?.(draft.trim())
  const [permission, setPermission] = useState(notifier.permission())
  // Turning notices on is the gesture a browser needs to ask; the shell and a phone answer for themselves.
  const enableNotify = async (value: boolean): Promise<void> => {
    onNotify(value)
    if (value && permission !== "granted") setPermission(await notifier.request())
  }
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable accessibilityLabel="Dismiss settings" style={styles.backdrop} onPress={close}>
        <Pressable style={styles.card} onPress={() => undefined}>
          <View style={styles.head}>
            <Text style={styles.title}>Settings</Text>
            <Pressable accessibilityLabel="Close settings" disabled={resetting} onPress={close} hitSlop={8}><Ionicons name="close" size={18} color={color.inkSecondary} /></Pressable>
          </View>
          {onAccount && <>
            <Text style={styles.section}>ACCOUNT</Text>
            <View style={styles.row}>
              <Text style={styles.label}>Account, plan and billing</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Manage account" onPress={() => { onClose(); onAccount() }} style={styles.mode}><Text style={styles.link}>Manage</Text></Pressable>
            </View>
          </>}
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
          <View style={styles.row}>
            <Text style={styles.label}>Attachments open</Text>
            <View style={styles.modes}>
              {([[false, "Over the chat"], [true, "In the side dock"]] as const).map(([value, label]) => (
                <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: mediaInDock === value }} onPress={() => onMediaInDock(value)} style={[styles.mode, mediaInDock === value && styles.modeOn]}>
                  <Text style={[styles.modeText, mediaInDock === value && styles.modeTextOn]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Tell me when Berry replies while I'm away</Text>
            <View style={styles.modes}>
              {([[true, "On"], [false, "Off"]] as const).map(([value, label]) => (
                <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: notify === value }} onPress={() => void enableNotify(value)} style={[styles.mode, notify === value && styles.modeOn]}>
                  <Text style={[styles.modeText, notify === value && styles.modeTextOn]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          {notify && permission === "denied" && <Text style={styles.label}>Notifications are blocked for this site. Allow them in the browser to hear back while away.</Text>}
          <DesktopUpdates />
          <Pressable accessibilityRole="button" accessibilityLabel={advanced ? "Hide advanced settings" : "Show advanced settings"} accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(held => !held)} style={styles.disclosure}>
            <Ionicons name={advanced ? "chevron-down" : "chevron-forward"} size={13} color={color.inkSection} />
            <Text style={styles.section}>ADVANCED</Text>
          </Pressable>
          {advanced && <>
            {onServer && <View style={styles.row}>
              <Text style={styles.label}>Machine address</Text>
              <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={commit} onBlur={commit} autoCapitalize="none" autoCorrect={false} style={styles.input} />
            </View>}
            <View style={styles.row}>
              <Text style={styles.label}>Assistant model</Text>
              <Text numberOfLines={1} style={styles.value}>{currentModel ?? "unavailable"}</Text>
            </View>
            {models.length > 1 && <ScrollView style={styles.models} contentContainerStyle={styles.modelsBody}>
              {models.map(name => (
                <Pressable key={name} accessibilityRole="button" accessibilityLabel={`Use ${name}`} accessibilityState={{ selected: name === currentModel }} onPress={() => { if (name !== currentModel) onSelectModel(name) }} style={({ pressed }) => [styles.model, pressed && styles.modelPressed]}>
                  <Text numberOfLines={1} style={[styles.modelName, name === currentModel && styles.modelOn]}>{name}</Text>
                  {name === currentModel && <Ionicons name="checkmark" size={14} color={color.accent} />}
                </Pressable>
              ))}
            </ScrollView>}
            <View style={styles.row}>
              <Text style={styles.label}>Machine details</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Show machine details" onPress={() => { onClose(); onDetails() }} style={styles.mode}><Text style={styles.link}>Show</Text></Pressable>
            </View>
            {onResume && <View style={styles.row}>
              <Text style={styles.label}>Continue paused work</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Resume machine" onPress={() => { onClose(); onResume() }} style={styles.mode}><Text style={styles.link}>Resume</Text></Pressable>
            </View>}
          </>}
          {onReset && <>
            <Text style={styles.section}>RESET MACHINE</Text>
            <Text style={styles.label}>Permanently erase this machine’s conversations, memory, files, process logs and browser data. Stop all work, close panels and restore default settings. Your account, sign-in and plan stay intact.</Text>
            {confirm && <Text style={styles.label}>This cannot be undone. Erase everything and start with a fresh machine?</Text>}
            {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
            <View style={styles.row}>
              {confirm && <Pressable accessibilityRole="button" disabled={resetting} onPress={() => setConfirm(false)}><Text style={styles.label}>Cancel</Text></Pressable>}
              <Pressable accessibilityRole="button" disabled={resetting} onPress={() => confirm ? void reset() : setConfirm(true)} style={styles.mode}>
                <Text style={{ color: color.danger, fontWeight: "600" }}>{resetting ? "Resetting machine…" : confirm ? "Erase everything" : "Reset machine"}</Text>
              </Pressable>
            </View>
          </>}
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
  link: { color: color.accent, fontSize: 12, fontWeight: "600" },
  value: { flexShrink: 1, color: color.inkSecondary, fontFamily: font.mono, fontSize: 11 },
  disclosure: { flexDirection: "row", alignItems: "center", gap: 6 },
  models: { maxHeight: 180, backgroundColor: color.fill, borderRadius: 8 },
  modelsBody: { paddingVertical: 4 },
  model: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 7 },
  modelPressed: { backgroundColor: color.surface },
  modelName: { flex: 1, color: color.ink, fontSize: 12.5 },
  modelOn: { color: color.accent, fontWeight: "600" },
}))
