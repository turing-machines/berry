import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, ScrollView, Text, View } from "react-native"
import { Action, Field, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { shellOf, type BerryShellApi } from "./shell.ts"
import { color } from "./theme.ts"

export function LocalSetup() {
  const shell = shellOf()
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<BerryShellApi["localStatus"]>>>>()
  const [origin, setOrigin] = useState("")
  const [advanced, setAdvanced] = useState(false)
  const [byok, setByok] = useState(false)
  const [provider, setProvider] = useState("openrouter")
  const [model, setModel] = useState("openai/gpt-4o-mini")
  const [key, setKey] = useState("")
  const [context, setContext] = useState("128000")
  const [output, setOutput] = useState("16384")
  const [busy, setBusy] = useState(false)
  const [browser, setBrowser] = useState(false)
  const [message, setMessage] = useState("")
  const locked = useRef(false)
  useEffect(() => {
    let alive = true
    void shell?.localStatus?.().then(value => {
      if (!alive) return
      setStatus(value); setOrigin(value.accountOrigin ?? ""); setMessage(value.message ?? "")
    }).catch(() => { if (alive) setMessage("Could not read local settings. Restart Berry and try again.") })
    return () => { alive = false }
  }, [])
  const run = async (operation: () => Promise<{ ok: boolean; error?: string } | undefined>, external = false) => {
    if (locked.current) return
    locked.current = true; setBusy(true); setBrowser(external)
    setMessage(external ? "Continue in your browser. You can cancel and try again." : "Opening your local machine…")
    try { const result = await operation(); if (!result?.ok) throw new Error(result?.error || "This action is unavailable. Restart Berry and try again.") }
    catch (error) { setMessage(error instanceof Error ? error.message : "Unable to open your local workspace.") }
    finally { locked.current = false; setBusy(false); setBrowser(false) }
  }
  return <ScrollView style={styles.screen} contentContainerStyle={[styles.content, { justifyContent: "center" }]} keyboardShouldPersistTaps="handled">
    <View style={{ width: "100%", maxWidth: 440, gap: 18 }}>
      <Text style={styles.brand}>Berry</Text><Text style={styles.heading}>Welcome to Berry</Text>
      <Note>Your machine and files stay on this computer. Sign in to use your Berry plan, or connect your own provider.</Note>
      {status?.email && <Note>Connected as {status.email}</Note>}
      <Action label="Sign in to Berry" primary disabled={busy || !status} onPress={() => void run(() => shell?.localConnect?.(origin.trim().replace(/\/$/, "")) ?? Promise.resolve(undefined), true)} />
      {browser && <Action label="Cancel sign-in" onPress={() => { void shell?.localConnectCancel?.().catch(() => setMessage("Could not cancel sign-in. Try again.")) }} />}
      {status?.cloud && <><Action label="Manage account and plan" disabled={busy} onPress={() => void run(() => shell?.openProfile?.() ?? Promise.resolve(undefined))} />
        <Action label="Disconnect this installation" disabled={busy} onPress={() => void run(() => shell?.localDisconnect?.() ?? Promise.resolve(undefined))} /></>}
      <Action label="Use my own API key" disabled={busy} selected={byok} onPress={() => setByok(value => !value)} />
      {byok && <Panel><View style={styles.row}>{["openrouter", "openai"].map(value => <Action key={value} label={value === "openrouter" ? "OpenRouter" : "OpenAI"} selected={provider === value} disabled={busy} onPress={() => { setProvider(value); setModel(value === "openai" ? "gpt-4o-mini" : "openai/gpt-4o-mini") }} />)}</View>
        <Field label="Model" value={model} onChange={setModel} disabled={busy} maxLength={200} />
        <Field label="API key" value={key} onChange={setKey} password disabled={busy} maxLength={8192} />
        <Field label="Context tokens" value={context} onChange={setContext} disabled={busy} />
        <Field label="Maximum output tokens" value={output} onChange={setOutput} disabled={busy} />
        <Note>Berry can run commands and access files with your user permissions.</Note>
        <Action label="Use my own provider" primary disabled={busy} onPress={() => void run(() => shell?.localConfigure?.({ provider, model: model.trim(), key: key.trim(), context: Number(context), maxOutput: Number(output) }) ?? Promise.resolve(undefined))} />
      </Panel>}
      <Action label="Account server" disabled={busy} selected={advanced} onPress={() => setAdvanced(value => !value)} />
      {advanced && <Field label="Server URL" value={origin} onChange={setOrigin} disabled={busy} maxLength={2048} />}
      {status && <Note>{status.persistent ? "Credentials are encrypted using this operating system’s credential storage." : "Secure credential storage is unavailable. Credentials will be kept only until you quit Berry."}</Note>}
      {status?.configured && <Action label="Open my local workspace" disabled={busy} onPress={() => void run(() => shell?.localStart?.() ?? Promise.resolve(undefined))} />}
      {busy && <ActivityIndicator color={color.accent} />}<Message text={message} />
    </View>
  </ScrollView>
}
