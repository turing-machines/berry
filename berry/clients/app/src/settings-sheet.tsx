import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { notifier } from "./notify"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { color, font, themedStyles } from "./theme"
import type { UiState } from "./ui-state.ts"

const choices: readonly Readonly<{ value: UiState["theme"]; label: string }>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
]

export type Appearance = Readonly<{
  theme: UiState["theme"]
  mediaInDock: boolean
  notify: boolean
  onTheme(theme: UiState["theme"]): void
  onMediaInDock(value: boolean): void
  onNotify(value: boolean): void
}>

/** The machine's own controls, present only where a machine stands behind the settings. */
export type MachineSettings = Readonly<{
  server: string
  models: readonly string[]
  currentModel: string | null
  onSelectModel(name: string): void
  onDetails(): void
  onServer?(server: string): void
  onResume?(): void
  onReset?(): Promise<void>
}>

const Choice = <T,>({ value, options, onChange }: Readonly<{ value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void }>) => (
  <View style={styles.modes}>
    {options.map(([option, label]) => (
      <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: value === option }} onPress={() => onChange(option)} style={[styles.mode, value === option && styles.modeOn]}>
        <Text style={[styles.modeText, value === option && styles.modeTextOn]}>{label}</Text>
      </Pressable>
    ))}
  </View>
)

/** One settings content for every host: the sheet over the chat and the account page's section. */
export const SettingsPanel = ({ appearance, machine, onAccount, onLeave }: Readonly<{
  appearance: Appearance
  machine?: MachineSettings
  onAccount?(): void
  /** Called before the panel hands the person to another place, so a sheet can close first. */
  onLeave?(): void
}>) => {
  const [advanced, setAdvanced] = useState(false)
  const [draft, setDraft] = useState(machine?.server ?? "")
  const [confirm, setConfirm] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [permission, setPermission] = useState(notifier.permission())
  // Turning notices on is the gesture a browser needs to ask; the shell and a phone answer for themselves.
  const enableNotify = async (value: boolean): Promise<void> => {
    appearance.onNotify(value)
    if (value && permission !== "granted") setPermission(await notifier.request())
  }
  const reset = async (): Promise<void> => {
    if (resetting || !machine?.onReset) return
    setResetting(true)
    setFailure(undefined)
    try { await machine.onReset(); onLeave?.() }
    catch (error) { setFailure(error instanceof Error ? error.message : "Could not reset this machine. Please try again.") }
    finally { setResetting(false) }
  }
  const commit = (): void => machine?.onServer?.(draft.trim())
  return <>
    {onAccount && <>
      <Text style={styles.section}>ACCOUNT</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Account, plan and billing</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Manage account" onPress={() => { onLeave?.(); onAccount() }} style={styles.mode}><Text style={styles.link}>Manage</Text></Pressable>
      </View>
    </>}
    <Text style={styles.section}>APPEARANCE</Text>
    <View style={styles.row}>
      <Text style={styles.label}>Theme</Text>
      <Choice value={appearance.theme} options={choices.map(choice => [choice.value, choice.label] as const)} onChange={appearance.onTheme} />
    </View>
    <View style={styles.row}>
      <Text style={styles.label}>Attachments open</Text>
      <Choice value={appearance.mediaInDock} options={[[false, "Over the chat"], [true, "In the side dock"]]} onChange={appearance.onMediaInDock} />
    </View>
    <Text style={styles.section}>NOTIFICATIONS</Text>
    <View style={styles.row}>
      <Text style={styles.label}>Tell me when Berry replies while I'm away</Text>
      <Choice value={appearance.notify} options={[[true, "On"], [false, "Off"]]} onChange={value => void enableNotify(value)} />
    </View>
    {appearance.notify && permission === "denied" && <Text style={styles.label}>Notifications are blocked for this site. Allow them in the browser to hear back while away.</Text>}
    <DesktopUpdates />
    {machine && <>
      <Pressable accessibilityRole="button" accessibilityLabel={advanced ? "Hide advanced settings" : "Show advanced settings"} accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(held => !held)} style={styles.disclosure}>
        <Ionicons name={advanced ? "chevron-down" : "chevron-forward"} size={13} color={color.inkSection} />
        <Text style={styles.section}>ADVANCED</Text>
      </Pressable>
      {advanced && <>
        {machine.onServer && <View style={styles.row}>
          <Text style={styles.label}>Machine address</Text>
          <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={commit} onBlur={commit} autoCapitalize="none" autoCorrect={false} style={styles.input} />
        </View>}
        <View style={styles.row}>
          <Text style={styles.label}>Assistant model</Text>
          <Text numberOfLines={1} style={styles.value}>{machine.currentModel ?? "unavailable"}</Text>
        </View>
        {machine.models.length > 1 && <ScrollView style={styles.models} contentContainerStyle={styles.modelsBody}>
          {machine.models.map(name => (
            <Pressable key={name} accessibilityRole="button" accessibilityLabel={`Use ${name}`} accessibilityState={{ selected: name === machine.currentModel }} onPress={() => { if (name !== machine.currentModel) machine.onSelectModel(name) }} style={({ pressed }) => [styles.model, pressed && styles.modelPressed]}>
              <Text numberOfLines={1} style={[styles.modelName, name === machine.currentModel && styles.modelOn]}>{name}</Text>
              {name === machine.currentModel && <Ionicons name="checkmark" size={14} color={color.accent} />}
            </Pressable>
          ))}
        </ScrollView>}
        <View style={styles.row}>
          <Text style={styles.label}>Machine details</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Show machine details" onPress={() => { onLeave?.(); machine.onDetails() }} style={styles.mode}><Text style={styles.link}>Show</Text></Pressable>
        </View>
        {machine.onResume && <View style={styles.row}>
          <Text style={styles.label}>Continue paused work</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Resume machine" onPress={() => { onLeave?.(); machine.onResume?.() }} style={styles.mode}><Text style={styles.link}>Resume</Text></Pressable>
        </View>}
      </>}
      {machine.onReset && <>
        <Text style={styles.section}>RESET MACHINE</Text>
        <Text style={styles.label}>Permanently erase this machine’s conversations, memory, files, process logs and browser data. Stop all work, close panels and restore default settings. Your account is not affected.</Text>
        {confirm && <Text style={styles.label}>This cannot be undone. Erase everything and start with a fresh machine?</Text>}
        {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
        <View style={styles.row}>
          {confirm && <Pressable accessibilityRole="button" disabled={resetting} onPress={() => setConfirm(false)}><Text style={styles.label}>Cancel</Text></Pressable>}
          <Pressable accessibilityRole="button" disabled={resetting} onPress={() => confirm ? void reset() : setConfirm(true)} style={styles.mode}>
            <Text style={{ color: color.danger, fontWeight: "600" }}>{resetting ? "Resetting machine…" : confirm ? "Erase everything" : "Reset machine"}</Text>
          </Pressable>
        </View>
      </>}
    </>}
  </>
}

/** The settings over the chat: the same panel in a sheet. */
export const SettingsSheet = ({ appearance, machine, onAccount, onClose }: Readonly<{
  appearance: Appearance
  machine?: MachineSettings
  onAccount?(): void
  onClose(): void
}>) => (
  <Modal visible transparent animationType="fade" onRequestClose={onClose}>
    <Pressable accessibilityLabel="Dismiss settings" style={styles.backdrop} onPress={onClose}>
      <Pressable style={styles.card} onPress={() => undefined}>
        <View style={styles.head}>
          <Text style={styles.title}>Settings</Text>
          <Pressable accessibilityLabel="Close settings" onPress={onClose} hitSlop={8}><Ionicons name="close" size={18} color={color.inkSecondary} /></Pressable>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <SettingsPanel appearance={appearance} {...(machine === undefined ? {} : { machine })} {...(onAccount === undefined ? {} : { onAccount })} onLeave={onClose} />
        </ScrollView>
      </Pressable>
    </Pressable>
  </Modal>
)

const styles = themedStyles(() => ({
  backdrop: { flex: 1, backgroundColor: color.scrim, alignItems: "center", justifyContent: "center", padding: 20 },
  card: { width: "100%", maxWidth: 480, maxHeight: "90%", backgroundColor: color.surface, borderRadius: 14, borderWidth: 1, borderColor: color.border, padding: 16, gap: 10 },
  scroll: { flexGrow: 0 },
  body: { gap: 10 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { color: color.ink, fontSize: 15, fontWeight: "700" },
  section: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.8, paddingTop: 6 },
  row: { minHeight: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  label: { flexShrink: 1, color: color.ink, fontSize: 13 },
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
