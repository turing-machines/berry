import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState, type ReactNode } from "react"
import type { UsagePage } from "../../../server/wire.ts"
import { Pressable, ScrollView, Text, TextInput, View } from "react-native"
import { Action, Field, Note, Panel, accountStyles } from "./account-ui.tsx"
import { notifier } from "./notify"
import { DesktopUpdates } from "./desktop-updates.tsx"
import { shellOf, type DesktopPreferences } from "./shell.ts"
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
  /** What the machine's generations have cost; absent where the machine does not meter its spend. */
  usage?(): Promise<UsagePage>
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

/** The spend as a person reads it: dollars spent, against the budget when one stands, and the generations counted. */
export const spendWords = (page: UsagePage): string => {
  const dollars = (usd: number): string => usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`
  const against = page.budgetUsd === undefined ? "" : ` of ${dollars(page.budgetUsd)}`
  const unpriced = page.unpriced === undefined ? "" : `, ${page.unpriced} unpriced`
  return `${dollars(page.spentUsd)}${against} · ${page.generations} generation${page.generations === 1 ? "" : "s"}${unpriced}`
}

const Row = ({ label, children }: Readonly<{ label: string; children: ReactNode }>) => (
  <View style={styles.row}><Text style={styles.label}>{label}</Text>{children}</View>
)

/** What this computer keeps outside the account: whether Berry stays up behind a closed window, and which Cloud it
 * pairs with. Present only under the desktop shell. */
const DesktopPanel = () => {
  const desktop = shellOf()?.desktopPreferences
  const [settings, setSettings] = useState<DesktopPreferences & Readonly<{ cloud: string }>>()
  const [devOrigin, setDevOrigin] = useState("")
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  useEffect(() => { if (desktop) void desktop().then(value => { setSettings(value); setDevOrigin(value.devCloudOrigin) }).catch(() => {}) }, [desktop])
  if (!desktop) return null
  const change = (value: Partial<DesktopPreferences>): void => {
    if (busy) return
    setBusy(true); setFailure(undefined)
    void desktop(value).then(setSettings).catch(error => setFailure(error instanceof Error ? error.message : "The setting could not be saved. Please try again.")).finally(() => setBusy(false))
  }
  return <>
    <Panel><Text style={accountStyles.subheading}>Background activity</Text>
      <Note>Keep Berry running when you close its window. Tasks continue on this computer. Use Quit Berry in the tray menu to stop the runtime and exit.</Note>
      <View style={accountStyles.row}><Action label={settings?.background === false ? "Keep running in background" : "Stop Berry when closing the window"} disabled={busy || settings === undefined} onPress={() => change({ background: settings?.background === false })} /></View>
    </Panel>
    <Panel><Text style={accountStyles.subheading}>Cloud</Text>
      <Note>{settings ? `This computer pairs with ${settings.cloud}. ` : ""}A dev Cloud is Berry Cloud run on this computer: switching pairs the same machine there, with its own sign-in. The tray menu has the same switch.</Note>
      <Field label="Dev Cloud address" value={devOrigin} onChange={setDevOrigin} url disabled={busy || settings === undefined} onSubmit={() => change({ devCloudOrigin: devOrigin })} />
      <View style={accountStyles.row}>
        <Action label="Save address" disabled={busy || settings === undefined || devOrigin === settings.devCloudOrigin} onPress={() => change({ devCloudOrigin: devOrigin })} />
        <Action label={settings?.devCloud ? "Use Berry Cloud" : "Use the dev Cloud"} disabled={busy || settings === undefined} onPress={() => change({ devCloud: !settings?.devCloud })} />
      </View>
      {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
    </Panel>
  </>
}

/** The settings as a screen of the app, the whole workspace to themselves: grouped cards the way the account page
 * has them, appearance first, then notices, this computer, and the machine's own controls last. */
export const SettingsScreen = ({ appearance, machine, onDone }: Readonly<{
  appearance: Appearance
  machine?: MachineSettings
  /** The settings hand the person back to the chat: after a reset, or when a control leads there. */
  onDone(): void
}>) => {
  const [advanced, setAdvanced] = useState(false)
  const [draft, setDraft] = useState(machine?.server ?? "")
  const [confirm, setConfirm] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [permission, setPermission] = useState(notifier.permission())
  // The spend is read when the advanced panel opens: a page of the record, never a guess kept in the client.
  const [spend, setSpend] = useState<UsagePage | "unmetered">()
  const usage = machine?.usage
  useEffect(() => {
    if (!advanced || usage === undefined) return
    let stale = false
    usage().then(page => { if (!stale) setSpend(page) }).catch(() => { if (!stale) setSpend("unmetered") })
    return () => { stale = true }
  }, [advanced, usage])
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
    catch (error) { setFailure(error instanceof Error ? error.message : "Could not reset this machine. Please try again.") }
    finally { setResetting(false) }
  }
  const commit = (): void => machine?.onServer?.(draft.trim())
  return (
    <ScrollView style={accountStyles.screen} contentContainerStyle={accountStyles.content} keyboardShouldPersistTaps="handled">
      <View style={accountStyles.frame}>
        <Text style={styles.section}>APPEARANCE</Text>
        <Panel>
          <Row label="Theme"><Choice value={appearance.theme} options={choices.map(choice => [choice.value, choice.label] as const)} onChange={appearance.onTheme} /></Row>
          <Row label="Attachments open"><Choice value={appearance.mediaInDock} options={[[false, "Over the chat"], [true, "In the side dock"]]} onChange={appearance.onMediaInDock} /></Row>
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
          <Pressable accessibilityRole="button" accessibilityLabel={advanced ? "Hide advanced settings" : "Show advanced settings"} accessibilityState={{ expanded: advanced }} onPress={() => setAdvanced(held => !held)} style={styles.disclosure}>
            <Ionicons name={advanced ? "chevron-down" : "chevron-forward"} size={13} color={color.inkSection} />
            <Text style={styles.section}>ADVANCED</Text>
          </Pressable>
          {advanced && <Panel>
            {machine.onServer && <Row label="Machine address">
              <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={commit} onBlur={commit} autoCapitalize="none" autoCorrect={false} style={styles.input} />
            </Row>}
            <Row label="Assistant model"><Text numberOfLines={1} style={styles.value}>{machine.currentModel ?? "unavailable"}</Text></Row>
            {machine.models.length > 1 && <ScrollView style={styles.models} contentContainerStyle={styles.modelsBody}>
              {machine.models.map(name => (
                <Pressable key={name} accessibilityRole="button" accessibilityLabel={`Use ${name}`} accessibilityState={{ selected: name === machine.currentModel }} onPress={() => { if (name !== machine.currentModel) machine.onSelectModel(name) }} style={({ pressed }) => [styles.model, pressed && styles.modelPressed]}>
                  <Text numberOfLines={1} style={[styles.modelName, name === machine.currentModel && styles.modelOn]}>{name}</Text>
                  {name === machine.currentModel && <Ionicons name="checkmark" size={14} color={color.accent} />}
                </Pressable>
              ))}
            </ScrollView>}
            {spend !== undefined && spend !== "unmetered" && <Row label="AI spend"><Text numberOfLines={1} style={styles.value}>{spendWords(spend)}</Text></Row>}
            <Row label="Machine details"><Pressable accessibilityRole="button" accessibilityLabel="Show machine details" onPress={() => { onDone(); machine.onDetails() }} style={styles.mode}><Text style={styles.link}>Show</Text></Pressable></Row>
            {machine.onResume && <Row label="Continue paused work"><Pressable accessibilityRole="button" accessibilityLabel="Resume machine" onPress={() => { onDone(); machine.onResume?.() }} style={styles.mode}><Text style={styles.link}>Resume</Text></Pressable></Row>}
          </Panel>}
          {machine.onReset && <>
            <Text style={styles.section}>RESET MACHINE</Text>
            <Panel>
              <Note>Permanently erase this machine’s conversations, memory, files, process logs and browser data. Stop all work, close panels and restore default settings. Your account is not affected.</Note>
              {confirm && <Note>This cannot be undone. Erase everything and start with a fresh machine?</Note>}
              {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
              <View style={accountStyles.row}>
                {confirm && <Action label="Cancel" disabled={resetting} onPress={() => setConfirm(false)} />}
                <Pressable accessibilityRole="button" disabled={resetting} onPress={() => confirm ? void reset() : setConfirm(true)} style={[accountStyles.button, styles.dangerButton]}>
                  <Text style={styles.dangerText}>{resetting ? "Resetting machine…" : confirm ? "Erase everything" : "Reset machine"}</Text>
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
  input: { flex: 1, minWidth: 200, color: color.ink, backgroundColor: color.fill, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, fontFamily: font.mono, fontSize: 12 },
  link: { color: color.accent, fontSize: 12, fontWeight: "600" },
  value: { flexShrink: 1, color: color.inkSecondary, fontFamily: font.mono, fontSize: 11 },
  disclosure: { flexDirection: "row", alignItems: "center", gap: 6 },
  models: { maxHeight: 180, backgroundColor: color.fill, borderRadius: 8 },
  modelsBody: { paddingVertical: 4 },
  model: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 7 },
  modelPressed: { backgroundColor: color.surface },
  modelName: { flex: 1, color: color.ink, fontSize: 12.5 },
  modelOn: { color: color.accent, fontWeight: "600" },
  dangerButton: { backgroundColor: color.noticeBg },
  dangerText: { color: color.danger, fontSize: 13, fontWeight: "600" },
}))
