import { useEffect, useRef, useState } from "react"
import { Text } from "react-native"
import { AccountClient } from "./account-client.ts"
import { Action, Field, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { shellOf } from "./shell.ts"
import { saveDownload } from "./save-download"
import { transferWords } from "./transfer-result.ts"

type Export = Readonly<{ id: string; state: string; expires_at: string; receipt?: { filename: string; bytes: number; sha256: string; checkpoint?: { manifestHash: string } } }>

export function AccountDataPanel({ client, email, enabled }: { client: AccountClient; email: string; enabled: boolean }) {
  const local = shellOf()?.exportData
  const [exports, setExports] = useState<Export[]>([])
  const [confirmation, setConfirmation] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [deletion, setDeletion] = useState(false)
  useEffect(() => {
    if (!enabled || deletion) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try { const values = await client.request<Export[]>("/api/account/data/exports"); if (active) setExports(values) }
      catch (error) { if (active) setMessage(error instanceof Error ? error.message : "Your exports could not be loaded.") }
      finally { if (active) timer = setTimeout(() => void refresh(), 5000) }
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [client, enabled, deletion])
  const perform = async (work: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true); setMessage("")
    try { await work() } catch (error) { setMessage(error instanceof Error ? error.message : "This operation could not finish.") }
    finally { pending.current = false; setBusy(false) }
  }
  if (deletion) return <Panel><Text style={styles.heading}>Deletion requested</Text><Note>Account access is disabled. Berry will remove your cloud files and account details and cancel subscriptions billed directly by Berry. App Store and Google Play subscriptions must be cancelled in your store account. Backup copies expire within 30 days and cannot reactivate this account. Local files on your computers stay there.</Note></Panel>
  return <Panel>
    <Text style={styles.heading}>Your data</Text>
    <Note>Exports include saved history and workspace files. Browser sign-ins and Berry service credentials are excluded. Finish calls and running commands before preparing an export.</Note>
    {local && <Action label="Export this computer" icon="download-outline" disabled={busy} onPress={() => void perform(async () => { if ((await local()).saved) setMessage("Your local export has been saved.") })} />}
    {enabled && <>
      <Note>Cloud exports remain available after your plan ends. Downloads expire after 24 hours.</Note>
      <Action label="Prepare cloud export" icon="cloud-download-outline" disabled={busy || exports.some(value => ["queued", "creating"].includes(value.state))} onPress={() => void perform(async () => {
        const value = await client.request<Export>("/api/account/data/exports", {}); setExports(previous => [value, ...previous.filter(item => item.id !== value.id)])
      })} />
      {exports.filter(value => value.state !== "expired").slice(0, 3).map(value => <Panel key={value.id}>
        <Note>{value.state === "queued" ? "Waiting for your cloud agent to finish work…" : value.state === "creating" ? "Preparing your download…" : value.state === "failed" ? "The export could not finish. Please prepare another export." : `Ready until ${new Date(value.expires_at).toLocaleString()}`}</Note>
        {value.state === "ready" && <>
          <Action label="Save export" disabled={busy} onPress={() => void perform(async () => {
            setMessage(transferWords(await saveDownload(client, `/api/account/data/exports/${value.id}/archive`, `berry-${value.receipt!.filename}`, value.receipt!.filename.endsWith(".json") ? "application/json" : "application/gzip")))
          })} />
          {value.receipt?.checkpoint && <Action label="Save account details" disabled={busy} onPress={() => void perform(async () => {
            setMessage(transferWords(await saveDownload(client, `/api/account/data/exports/${value.id}/account`, "berry-account.json", "application/json")))
          })} />}
        </>}
      </Panel>)}
      <Text style={styles.heading}>Delete account</Text>
      <Note>This permanently removes your cloud data, disables all installations and cancels subscriptions billed directly by Berry. If you subscribed through the App Store or Google Play, cancel in your store account first; account deletion does not stop store billing. Local files stay on your computers. Required financial records remain; backup copies expire within 30 days. Export what you need first.</Note>
      <Field label="Type your account email to confirm" value={confirmation} onChange={setConfirmation} email />
      <Action label="Delete account and cloud data" disabled={busy || confirmation.trim().toLowerCase() !== email.toLowerCase()} onPress={() => void perform(async () => {
        await client.request("/api/account/data/delete", { email: confirmation }); setDeletion(true)
      })} />
    </>}
    {!!message && <Message text={message} />}
  </Panel>
}
