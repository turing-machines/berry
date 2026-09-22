import { useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import { AccountClient, AccountError } from "./account-client.ts"
import { Action, Field, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { writeClipboard } from "./clipboard"

type MailAddress = Readonly<{ id: string; address: string; handle: string; kind: "cloud" | "desktop"; label: string; createdAt: string }>
type Addresses = Readonly<{ domain: string; addresses: readonly MailAddress[] }>

/** Each of the person's machines has an email address of its own; here they see it, copy it and name it. */
export function MailAddressesPanel({ client }: { client: AccountClient }) {
  const [value, setValue] = useState<Addresses>()
  const [offered, setOffered] = useState(true)
  const [handles, setHandles] = useState<Readonly<Record<string, string>>>({})
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [copied, setCopied] = useState("")
  const lock = useRef(false)
  useEffect(() => {
    let live = true
    void client.request<Addresses>("/api/account/mail").then(result => { if (live) { setValue(result); setHandles(Object.fromEntries(result.addresses.map(item => [item.id, item.handle]))) } })
      .catch(error => { if (!live) return; if (error instanceof AccountError && error.code === "mail_not_offered") setOffered(false); else setMessage("Email addresses could not be loaded. Reopen this page to try again.") })
    return () => { live = false }
  }, [client])
  const claim = async (item: MailAddress) => {
    const handle = (handles[item.id] ?? "").trim().toLowerCase()
    if (lock.current || !handle || handle === item.handle) return
    lock.current = true; setBusy(true); setMessage("")
    try {
      const claimed = await client.request<MailAddress>("/api/account/mail", { id: item.id, handle })
      setValue(current => current && { ...current, addresses: current.addresses.map(address => address.id === claimed.id ? claimed : address) })
      setHandles(current => ({ ...current, [claimed.id]: claimed.handle }))
    } catch (error) { setMessage(error instanceof Error ? error.message : "The name could not be saved. Please try again.") }
    finally { lock.current = false; setBusy(false) }
  }
  if (!offered) return <Panel><Text style={styles.subheading}>Email</Text><Note>Email addresses for your Berry are not available on this Berry yet.</Note></Panel>
  return <>
    <Panel><Text style={styles.subheading}>Your Berry’s email</Text>
      <Note>Each of your Berry machines has an email address of its own. Berry gives it out when a sign-up, a booking or a shop needs one, and reads what arrives there. Choose the name before the @ once; letters to the old name are not forwarded.</Note>
      {!value && !message && <Note>Loading…</Note>}
    </Panel>
    {value?.addresses.map(item => <Panel key={item.id}>
      <Text style={styles.subheading}>{item.kind === "cloud" ? "Berry in the cloud" : item.label}</Text>
      <Text selectable testID={`mail-address-${item.kind}`} style={styles.note}>{item.address}</Text>
      <View style={styles.row}>
        <Action label={copied === item.id ? "Copied" : "Copy address"} icon="copy-outline" disabled={busy} onPress={() => { void writeClipboard(item.address).then(done => { if (done) setCopied(item.id) }) }} />
      </View>
      <Field label={`Name before @${value.domain}`} value={handles[item.id] ?? item.handle} onChange={text => setHandles(current => ({ ...current, [item.id]: text }))} disabled={busy} maxLength={32} onSubmit={() => void claim(item)} />
      <View style={styles.row}><Action label="Save name" primary disabled={busy || (handles[item.id] ?? item.handle).trim().toLowerCase() === item.handle} onPress={() => void claim(item)} /></View>
    </Panel>)}
    {value && value.addresses.length === 0 && <Panel><Note>No Berry machine stands under this account yet. Open a chat to start one, and its address appears here.</Note></Panel>}
    <Message text={message} />
  </>
}
