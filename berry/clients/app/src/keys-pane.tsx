import { useCallback, useEffect, useMemo, useState } from "react"
import { Pressable, Text, TextInput, View } from "react-native"
import type { WireSecret, WireSecrets } from "../../../server/wire.ts"
import { Action, Note, Panel, accountStyles } from "./account-ui.tsx"
import { Api, ApiError } from "./api.ts"
import { color, themedStyles } from "./theme"

/** A key's name as the assistant says it: upper snake case, so it reads as a name and never as prose. */
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/
const COMMANDS = "exec"

/** Where a key may be used, as a person reads it: a website by its host, the commands the assistant runs, a
 * connected service by its name. */
export const placeWords = (use: string): string =>
  use === COMMANDS ? "Commands" : use.startsWith("mcp:") ? `Service: ${use.slice(4)}` : use.replace(/^https:\/\//, "")

/** A website the person typed, as the place a key may be used: its origin alone. A page's path, a query or a plain
 * http address outside this computer is refused, since a key must never travel unencrypted to another host. */
export const placeOf = (typed: string): string | undefined => {
  const text = typed.trim()
  if (/^mcp:[A-Za-z0-9_.-]{1,64}$/.test(text)) return text
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
    if (url.protocol === "https:" && url.hostname.includes(".")) return url.origin
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return url.origin
  } catch { /* Words that are no address are no place. */ }
  return undefined
}

const when = (iso: string | undefined): string => {
  if (iso === undefined) return "Never used"
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? `Used ${date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "Never used"
}

type Editing = Readonly<{ name?: string }>

/** The editor of one key: its name (fixed once it stands), its value (masked, never shown back, emptied the moment it
 * is sent) and where it may be used. A standing key keeps its value when the field is left empty. */
const KeyEditor = ({ api, standing, onDone }: Readonly<{ api: Api; standing?: WireSecret; onDone(saved: boolean): void }>) => {
  const [name, setName] = useState(standing?.name ?? "")
  const [value, setValue] = useState("")
  const [uses, setUses] = useState<readonly string[]>(standing?.uses ?? [])
  const [place, setPlace] = useState("")
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const places = uses.filter(use => use !== COMMANDS)
  const commands = uses.includes(COMMANDS)
  const addPlace = (): void => {
    const held = placeOf(place)
    if (held === undefined) { setFailure("Type a website's address, like api.example.com (an https address), or mcp:service-name."); return }
    setFailure(undefined)
    setUses(current => [...new Set([...current, held])])
    setPlace("")
  }
  const save = async (): Promise<void> => {
    if (busy) return
    if (!NAME.test(name)) { setFailure("A key's name uses capital letters, digits and underscores, like GITHUB_TOKEN."); return }
    if (standing === undefined && value.trim() === "") { setFailure("Paste the key's value."); return }
    setBusy(true); setFailure(undefined)
    const given = value
    // The value leaves this client's state before the call returns: nothing keeps it after the send.
    setValue("")
    try {
      await api.putSecret(name, { ...(given.trim() === "" ? {} : { value: given }), uses })
      onDone(true)
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message.replace(/^[a-z_]+ — /, "") : "The key could not be saved. Please try again.")
      setBusy(false)
    }
  }
  return <View style={styles.editor}>
    <Text style={accountStyles.label}>Name</Text>
    <TextInput accessibilityLabel="Key name" value={name} editable={standing === undefined && !busy} autoCapitalize="characters" autoCorrect={false} maxLength={64}
      placeholder="GITHUB_TOKEN" placeholderTextColor={color.inkFaint} onChangeText={text => setName(text.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
      style={[accountStyles.input, standing !== undefined && { opacity: 0.7 }]} />
    <Text style={accountStyles.label}>{standing === undefined ? "Key" : "New key (leave empty to keep the current one)"}</Text>
    <TextInput accessibilityLabel="Key value" value={value} editable={!busy} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" maxLength={16_384}
      placeholder={standing === undefined ? "Paste the key" : `…${standing.hint}`} placeholderTextColor={color.inkFaint} onChangeText={setValue} style={accountStyles.input} />
    <Text style={accountStyles.label}>Where it may be used</Text>
    {places.length > 0 && <View style={accountStyles.row}>
      {places.map(use => <Pressable key={use} accessibilityRole="button" accessibilityLabel={`Remove ${placeWords(use)}`} disabled={busy} onPress={() => setUses(current => current.filter(held => held !== use))} style={styles.chip}>
        <Text style={styles.chipText}>{placeWords(use)}  ×</Text>
      </Pressable>)}
    </View>}
    <View style={[accountStyles.row, { flexWrap: "nowrap" }]}>
      <TextInput accessibilityLabel="Website where the key may be used" value={place} editable={!busy} autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={256}
        placeholder="api.example.com" placeholderTextColor={color.inkFaint} onChangeText={setPlace} onSubmitEditing={addPlace} style={[accountStyles.input, { flex: 1 }]} />
      <Action label="Add" disabled={busy || place.trim() === ""} onPress={addPlace} />
    </View>
    <Pressable accessibilityRole="switch" accessibilityLabel="Commands the assistant runs may use this key" accessibilityState={{ checked: commands, disabled: busy }} disabled={busy}
      onPress={() => setUses(current => commands ? current.filter(use => use !== COMMANDS) : [...current, COMMANDS])} style={styles.toggle}>
      <View style={[styles.box, commands && styles.boxOn]}>{commands && <Text style={styles.tick}>✓</Text>}</View>
      <Text style={styles.toggleText}>Commands the assistant runs on its computer may use this key</Text>
    </Pressable>
    {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
    <View style={accountStyles.row}>
      <Action label="Cancel" disabled={busy} onPress={() => { setValue(""); onDone(false) }} />
      <Action label={busy ? "Saving…" : "Save key"} primary disabled={busy} onPress={() => void save()} />
    </View>
  </View>
}

/** The keys of this agent, in the settings: what the assistant may use for the person at a service, by name. A key is
 * given here (or through a card the assistant shows, or pasted as NAME=… in the chat) and kept in the agent's key
 * store; it never enters the chat's history or the assistant's words, and it is used only where it is allowed. The
 * pane reads names, places and a hint, never a value. */
export const KeysPanel = ({ server }: Readonly<{ server: string }>) => {
  const api = useMemo(() => new Api(server), [server])
  const [keys, setKeys] = useState<WireSecrets>()
  const [failure, setFailure] = useState<string>()
  const [editing, setEditing] = useState<Editing>()
  const [removing, setRemoving] = useState<string>()
  const load = useCallback(async (): Promise<void> => {
    try { setKeys(await api.secrets(AbortSignal.timeout(15_000))); setFailure(undefined) }
    catch (error) { setFailure(error instanceof ApiError && error.code === "secrets_unavailable" ? "This agent cannot keep keys yet." : "Keys could not be read. Please try again.") }
  }, [api])
  useEffect(() => { void load() }, [load])
  const remove = async (name: string): Promise<void> => {
    try { await api.forgetSecret(name); setRemoving(undefined); await load() }
    catch { setFailure(`${name} could not be removed. Please try again.`) }
  }
  const standing = editing?.name === undefined ? undefined : keys?.secrets.find(key => key.name === editing.name)
  return <Panel>
    <Note>Keys let your agent use a service for you, like an API key or a token. A key is kept in this agent’s key store, never in the chat’s history, and the assistant can use it only on the websites and in the places you allow here. Nobody can read a key back after it is saved, including the assistant.</Note>
    {keys?.secrets.map(key => <View key={key.name} style={styles.key}>
      <View style={styles.keyHead}>
        <Text style={styles.name} selectable>{key.name}</Text>
        <Text style={styles.hint}>…{key.hint}</Text>
      </View>
      <View style={accountStyles.row}>
        {key.uses.length === 0 ? <Text style={styles.meta}>Not allowed anywhere yet</Text>
          : key.uses.map(use => <View key={use} style={styles.chip}><Text style={styles.chipText}>{placeWords(use)}</Text></View>)}
      </View>
      <Text style={styles.meta}>{when(key.used)}</Text>
      {editing?.name === key.name ? <KeyEditor api={api} {...(standing === undefined ? {} : { standing })} onDone={saved => { setEditing(undefined); if (saved) void load() }} />
        : removing === key.name ? <View style={accountStyles.row}>
          <Note>Remove {key.name}? The assistant will not be able to use it anymore.</Note>
          <Action label="Cancel" onPress={() => setRemoving(undefined)} />
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${key.name}`} onPress={() => void remove(key.name)} style={[accountStyles.button, styles.danger]}>
            <Text style={styles.dangerText}>Remove</Text>
          </Pressable>
        </View>
        : <View style={accountStyles.row}>
          <Action label="Change" onPress={() => setEditing({ name: key.name })} />
          <Action label="Remove" onPress={() => setRemoving(key.name)} />
        </View>}
    </View>)}
    {keys !== undefined && keys.secrets.length === 0 && editing === undefined && <Note>No keys yet.</Note>}
    {editing !== undefined && editing.name === undefined ? <KeyEditor api={api} onDone={saved => { setEditing(undefined); if (saved) void load() }} />
      : editing === undefined && <View style={accountStyles.row}><Action label="Add key" icon="key-outline" disabled={keys === undefined} onPress={() => setEditing({})} /></View>}
    {failure && <Text accessibilityRole="alert" style={{ color: color.danger }}>{failure}</Text>}
  </Panel>
}

const styles = themedStyles(() => ({
  editor: { gap: 8, paddingTop: 4 },
  key: { gap: 6, paddingVertical: 8, borderTopWidth: 1, borderColor: color.border },
  keyHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  name: { color: color.ink, fontSize: 14, fontWeight: "600", fontFamily: "monospace" },
  hint: { color: color.inkMuted, fontSize: 12, fontFamily: "monospace" },
  meta: { color: color.inkMuted, fontSize: 12 },
  chip: { backgroundColor: color.fill, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { color: color.ink, fontSize: 12 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: color.inkMuted, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: color.accent, borderColor: color.accent },
  tick: { color: color.surface, fontSize: 13, fontWeight: "700" },
  toggleText: { flexShrink: 1, color: color.ink, fontSize: 13 },
  danger: { backgroundColor: color.noticeBg },
  dangerText: { color: color.danger, fontSize: 13, fontWeight: "600" },
}))
