import { createContext, useEffect, useRef, useState } from "react"
import { Platform, Switch, Text, TextInput, View } from "react-native"
import { AccountClient } from "./account-client.ts"
import { clientEnvironment } from "./client-environment"
import { shellOf } from "./shell"
import { Action, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"

type Preferences = Readonly<{ taskEmail: boolean; productEmail: boolean; analytics: boolean }>
type Case = Readonly<{ id: string; category: string; message: string; state: string; reply: string | null }>
export const CustomerContext = createContext<AccountClient | undefined>(undefined)
export function productEvent(client: AccountClient | undefined, event: string, id = clientEnvironment.identity()): void {
  if (!client) return
  // No content, URL, email, device identifier or arbitrary metadata enters this boundary.
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent
  const platform = shellOf() ? (/Windows/.test(agent) ? "windows" : /Macintosh|Mac OS/.test(agent) ? "macos" : "linux") : Platform.OS
  void client.request("/api/account/events", { id, event, platform }).catch(() => {})
}

export function NotificationPreferences({ client }: { client: AccountClient }) {
  const [value, setValue] = useState<Preferences>()
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("")
  const lock = useRef(false)
  useEffect(() => { let live = true; void client.request<Preferences>("/api/account/preferences").then(result => { if (live) setValue(result) }).catch(() => { if (live) setMessage("Preferences could not be loaded. Reopen this page to try again.") }); return () => { live = false } }, [client])
  const change = async (next: Preferences) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setMessage("")
    try { setValue(await client.request<Preferences>("/api/account/preferences", next)) }
    catch { setMessage("Preferences could not be saved. Please try again.") }
    finally { lock.current = false; setBusy(false) }
  }
  return <Panel><Text style={styles.subheading}>Email and privacy</Text>
    <Note>Security, billing and replies to your support requests remain enabled. Optional email and product analytics are off until you choose them.</Note>
    {([["taskEmail", "Email me when Berry has an update and no phone receives a push"], ["productEmail", "Send me a welcome email"], ["analytics", "Share usage events to help improve Berry"]] as const).map(([key, label]) =>
      <View key={key} style={styles.row}><Text style={[styles.note, { flex: 1 }]}>{label}</Text><Switch accessibilityLabel={label} value={value?.[key] ?? false} disabled={!value || busy} onValueChange={checked => { if (value) void change({ ...value, [key]: checked }) }} /></View>)}
    <Note>Usage events contain actions such as opening an offer or copying a result, never your messages or files. Turning this off deletes your recorded usage events.</Note>
    <Message text={message} />
  </Panel>
}

export function SupportPanel({ client, excerpt }: { client: AccountClient; excerpt?: string }) {
  const [category, setCategory] = useState(excerpt === undefined ? "problem" : "harmful_content")
  const [message, setMessage] = useState(""), [includeExcerpt, setIncludeExcerpt] = useState(false)
  const [status, setStatus] = useState(""), [busy, setBusy] = useState(false)
  const [cases, setCases] = useState<readonly Case[]>([])
  const operation = useRef(clientEnvironment.identity()), lock = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; void refresh(); return () => { alive.current = false } }, [client])
  async function refresh() {
    try { const result = await client.request<readonly Case[]>("/api/account/support"); if (alive.current) setCases(result) }
    catch { if (alive.current) setStatus("Requests could not be loaded. Tap Refresh to try again.") }
  }
  const edit = (change: () => void) => { if (!lock.current) { operation.current = clientEnvironment.identity(); change() } }
  const send = async () => {
    if (lock.current || !message.trim()) return
    lock.current = true; setBusy(true); setStatus("")
    try {
      const result = await client.request<{ id: string }>("/api/account/support", { id: operation.current, category, message, includeExcerpt,
        ...(includeExcerpt && excerpt !== undefined ? { excerpt: excerpt.slice(0, 8000) } : {}) })
      if (!alive.current) return
      setStatus(`Request received: ${result.id}. You can read our reply here.`); setMessage(""); operation.current = clientEnvironment.identity()
      await refresh()
    } catch (error) { if (alive.current) setStatus(error instanceof Error ? error.message : "Your request could not be sent. Please try again.") }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  return <>
    <Panel><Text style={styles.subheading}>Contact Berry support</Text>
      <Note>Describe what happened. Do not include passwords, payment details or other secrets. Your conversation and files are not attached automatically.</Note>
      <View style={styles.row}>{([["problem", "Something went wrong"], ["billing", "Billing"], ["harmful_content", "Report harmful content"], ["feedback", "Feedback"]] as const).map(([id, label]) =>
        <Action key={id} label={label} selected={category === id} disabled={busy} onPress={() => edit(() => setCategory(id))} />)}</View>
      <TextInput accessibilityLabel="Describe the problem" multiline maxLength={4000} value={message} editable={!busy} onChangeText={text => edit(() => setMessage(text))} style={[styles.input, { minHeight: 110, textAlignVertical: "top" }]} />
      {excerpt !== undefined && <><View style={styles.row}><Text style={[styles.note, { flex: 1 }]}>Include the selected text with this report</Text><Switch accessibilityLabel="Include selected text" value={includeExcerpt} disabled={busy} onValueChange={value => edit(() => setIncludeExcerpt(value))} /></View>
        {includeExcerpt && <Text selectable style={styles.note}>{excerpt.slice(0, 8000)}</Text>}{excerpt.length > 8000 && <Note>Only the first 8,000 characters can be included.</Note>}</>}
      <Action label={busy ? "Sending…" : "Send request"} primary disabled={busy || !message.trim()} onPress={() => void send()} />
      <Message text={status} />
    </Panel>
    <View style={styles.row}><Text style={styles.subheading}>Your requests</Text><Action label="Refresh" disabled={busy} onPress={() => void refresh()} /></View>
    {cases.map(item => <Panel key={item.id}><Text selectable style={styles.note}>{item.id} · {item.state}</Text><Text selectable style={styles.note}>{item.message}</Text>
      {item.reply ? <><Text style={styles.subheading}>Berry support</Text><Text selectable style={styles.note}>{item.reply}</Text></> : <Note>Waiting for a reply.</Note>}</Panel>)}
  </>
}
