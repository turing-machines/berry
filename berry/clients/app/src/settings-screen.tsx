import { useEffect, useState, type ReactNode } from "react"
import { Platform, Pressable, ScrollView, Text, View } from "react-native"
import { Action, Note, Panel, accountStyles } from "./account-ui.tsx"
import { notifier } from "./notify"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { KeysPanel } from "./keys-pane.tsx"
import { shellOf, type DesktopPreferences } from "./shell.ts"
import { color, themedStyles } from "./theme"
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

/** User actions on the current agent, without exposing runtime configuration. */
export type MachineSettings = Readonly<{
  onReset?(): Promise<void>
  /** The agent's door, where its keys are listed and given. */
  server?: string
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

const Row = ({ label, children }: Readonly<{ label: string; children: ReactNode }>) => (
  <View style={styles.row}><Text style={styles.label}>{label}</Text>{children}</View>
)

/** Closing the window is a user preference; host configuration belongs to the shell. */
const DesktopPanel = () => {
  const desktop = shellOf()?.desktopPreferences
  const [settings, setSettings] = useState<DesktopPreferences & Readonly<{ cloud: string }>>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  useEffect(() => { if (desktop) void desktop().then(setSettings).catch(() => {}) }, [desktop])
  if (!desktop) return null
  const change = (value: Partial<DesktopPreferences>): void => {
    if (busy) return
    setBusy(true); setFailure(undefined)
    void desktop(value).then(setSettings).catch(error => setFailure(error instanceof Error ? error.message : "The setting could not be saved. Please try again.")).finally(() => setBusy(false))
  }
  return <>
    <Panel><Text style={accountStyles.subheading}>Background activity</Text>
      <Note>Keep Berry running when you close its window. Tasks continue on this computer. Use Quit Berry in the tray menu to stop your agent and exit.</Note>
      <View style={accountStyles.row}><Action label={settings?.background === false ? "Keep running in background" : "Stop Berry when closing the window"} disabled={busy || settings === undefined} onPress={() => change({ background: settings?.background === false })} /></View>
      {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
    </Panel>
  </>
}

/** The settings as a screen of the app, the whole workspace to themselves: grouped cards the way the account page
 * has them, appearance first, then notices, this computer, the agent's keys, and agent actions last. */
export const SettingsScreen = ({ appearance, machine, onDone }: Readonly<{
  appearance: Appearance
  machine?: MachineSettings
  /** The settings hand the person back to the chat: after a reset, or when a control leads there. */
  onDone(): void
}>) => {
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
    try { await machine.onReset(); onDone() }
    catch (error) { setFailure(error instanceof Error ? error.message : "Could not reset this agent. Please try again.") }
    finally { setResetting(false) }
  }
  return (
    <ScrollView style={accountStyles.screen} contentContainerStyle={accountStyles.content} keyboardShouldPersistTaps="handled">
      <View style={accountStyles.frame}>
        <Text style={styles.section}>APPEARANCE</Text>
        <Panel>
          <Row label="Theme"><Choice value={appearance.theme} options={choices.map(choice => [choice.value, choice.label] as const)} onChange={appearance.onTheme} /></Row>
          {Platform.OS === "web" && <Row label="Attachments open"><Choice value={appearance.mediaInDock} options={[[false, "Over the chat"], [true, "In the side dock"]]} onChange={appearance.onMediaInDock} /></Row>}
        </Panel>
        <Text style={styles.section}>NOTIFICATIONS</Text>
        <Panel>
          <Row label="Tell me when Berry replies while I'm away"><Choice value={appearance.notify} options={[[true, "On"], [false, "Off"]]} onChange={value => void enableNotify(value)} /></Row>
          {appearance.notify && permission === "denied" && <Note>Notifications are blocked for this site. Allow them in the browser to hear back while away.</Note>}
        </Panel>
        {shellOf()?.desktopPreferences && <>
          <Text style={styles.section}>THIS COMPUTER</Text>
          <DesktopPanel />
        </>}
        <DesktopUpdates />
        {machine && <>
          {machine.server !== undefined && <>
            <Text style={styles.section}>KEYS</Text>
            <KeysPanel server={machine.server} />
          </>}
          {machine.onReset && <>
            <Text style={styles.section}>RESET AGENT</Text>
            <Panel>
              <Note>Permanently erase this agent’s conversations, saved information, files and browser data. Stop its work and restore default settings. Your account is not affected.</Note>
              {confirm && <Note>This cannot be undone. Erase everything and start with a fresh agent?</Note>}
              {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
              <View style={accountStyles.row}>
                {confirm && <Action label="Cancel" disabled={resetting} onPress={() => setConfirm(false)} />}
                <Pressable accessibilityRole="button" disabled={resetting} onPress={() => confirm ? void reset() : setConfirm(true)} style={[accountStyles.button, styles.dangerButton]}>
                  <Text style={styles.dangerText}>{resetting ? "Resetting agent…" : confirm ? "Erase everything" : "Reset agent"}</Text>
                </Pressable>
              </View>
            </Panel>
          </>}
        </>}
      </View>
    </ScrollView>
  )
}

const styles = themedStyles(() => ({
  section: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.8, paddingHorizontal: 4 },
  row: { minHeight: 32, flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 },
  label: { flexShrink: 1, color: color.ink, fontSize: 13 },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4 },
  modeOn: { backgroundColor: color.surface },
  modeText: { color: color.inkSecondary, fontSize: 12 },
  modeTextOn: { color: color.ink, fontWeight: "600" },
  dangerButton: { backgroundColor: color.noticeBg },
  dangerText: { color: color.danger, fontSize: 13, fontWeight: "600" },
}))
