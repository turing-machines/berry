import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import { Action, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { shellOf, type DesktopUpdateState, type UpdateAction } from "./shell.ts"

/** One projection of the native update owner; web/mobile never emulate an installer. */
export function DesktopUpdates({ compact = false, onOpen }: { compact?: boolean; onOpen?: () => void }) {
  const [state, setState] = useState<DesktopUpdateState>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const shell = shellOf()
    let active = true
    const receive = (value: DesktopUpdateState) => { if (active) setState(held => held && held.revision > value.revision ? held : value) }
    const off = shell?.onUpdate?.(receive)
    void shell?.updates?.().then(receive).catch(() => { if (active) setError("Update settings could not load.") })
    return () => { active = false; off?.() }
  }, [])
  if (!shellOf()?.updates) return null
  const perform = async (action: UpdateAction, value?: boolean) => {
    if (busy) return
    setBusy(true); setError(undefined)
    try { const result = await shellOf()?.updates?.(action, value); if (result) setState(held => held && held.revision > result.revision ? held : result) }
    catch { setError("The update could not start. Please try again.") }
    finally { setBusy(false) }
  }
  const phase = state?.phase
  if (compact) return phase === "ready" || phase === "waiting"
    ? <Action label={phase === "ready" ? "Update ready" : "Update scheduled"} onPress={() => onOpen?.()} /> : null
  return <Panel>
    <Text style={styles.subheading}>Software update</Text>
    {state && <Note>Berry {state.current}{state.version ? ` · ${state.version} available` : ""}</Note>}
    {phase === "unavailable" ? <Note>Automatic updates are available in release distributions. This build can be replaced without removing your data.</Note> : <>
      {phase === "checking" && <Note>Checking for updates…</Note>}
      {phase === "downloading" && <Note>Downloading in the background · {state?.progress ?? 0}%</Note>}
      {phase === "ready" && <Note>Your update is ready. Berry will return to your workspace after restarting.</Note>}
      {state?.message && <Note>{state.message}</Note>}
      <View style={styles.row}>
        {(phase === "idle" || phase === "error") && <Action label={phase === "error" ? "Try again" : "Check for updates"} disabled={busy} onPress={() => void perform("check")} />}
        {phase === "available" && <Action label="Download update" disabled={busy} onPress={() => void perform("download")} />}
        {phase === "ready" && <Action label="Update and restart" disabled={busy} onPress={() => void perform("install")} />}
        {(phase === "waiting" || phase === "downloading") && <Action label={phase === "waiting" ? "Cancel scheduled update" : "Cancel download"} disabled={busy} onPress={() => void perform("cancel")} />}
      </View>
      {state && phase !== "installing" && <Action label={state.automatic ? "Automatic downloads: on" : "Automatic downloads: off"} disabled={busy} onPress={() => void perform("automatic", !state.automatic)} />}
    </>}
    {error && <Note>{error}</Note>}
  </Panel>
}
