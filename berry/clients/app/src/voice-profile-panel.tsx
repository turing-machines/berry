import { useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import type { AccountClient } from "./account-client.ts"
import { Action, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import { color, themedStyles } from "./theme"
import { captureVoice } from "./voice-capture"
import { VoiceEnrollment, type VoiceEnrollmentState } from "./voice-enrollment.ts"
import { voiceDevice } from "./voice-device.ts"

const clock = (ms: number): string => `0:${String(Math.floor(ms / 1000)).padStart(2, "0")}`

/** The person's voice as a card of the account: whether Berry knows it, the way to teach it in one short
 * recording, and the way to forget it. Cloud judges the sound and answers in words the card repeats. */
export function VoiceProfilePanel({ client }: { client: AccountClient }) {
  const held = useRef<VoiceEnrollment | undefined>(undefined)
  const [state, setState] = useState<VoiceEnrollmentState>({ phase: "loading" })
  useEffect(() => {
    const enrollment = new VoiceEnrollment(client, captureVoice, setState, voiceDevice())
    held.current = enrollment
    void enrollment.refresh()
    return () => { enrollment.end(); held.current = undefined }
  }, [client])
  const enrollment = held.current
  const busy = state.phase === "saving" || state.phase === "removing" || state.phase === "loading"
  const seconds = enrollment?.capturedSeconds ?? 0
  return <Panel>
    <Text style={styles.subheading}>Your voice</Text>
    <Note>Berry learns your voice so a recording can tell your words from other people's. Speak for 10 to 15 seconds, alone, as you would in a meeting: read the lines below, or say anything you like. Berry keeps a voice signature, never the sound, and refines it from your own speech in later recordings.</Note>
    {(state.phase === "idle" || state.phase === "listening") && <Text style={local.passage}>{READING}</Text>}
    <Note>{state.phase === "loading" ? "Checking your voice profile…" : state.profile?.enrolled ? "Berry knows your voice." : "Berry does not know your voice yet."}</Note>
    {state.phase === "listening" && <View style={local.meter} accessibilityRole="progressbar" accessibilityLabel="Listening">
      <View style={[local.level, { width: `${Math.min(100, Math.round((state.level ?? 0) * 400))}%` }]} />
      <Text style={local.clock}>{`Listening · ${clock(state.elapsedMs ?? 0)} of ${clock(VoiceEnrollment.LISTEN_SECONDS * 1000)}`}</Text>
    </View>}
    {state.phase === "captured" && <Note>{`Recorded ${Math.round(seconds)} seconds. Save it, or record again.`}</Note>}
    <View style={styles.row}>
      {(state.phase === "idle") && <Action label={state.profile?.enrolled ? "Record my voice again" : "Record my voice"} icon="mic-outline" primary disabled={busy} onPress={() => void enrollment?.listen()} />}
      {state.phase === "listening" && <Action label="Stop" icon="stop" primary disabled={(state.elapsedMs ?? 0) < VoiceEnrollment.MINIMUM_SECONDS * 1000} onPress={() => enrollment?.stop()} />}
      {state.phase === "captured" && <Action label="Save my voice" icon="checkmark" primary onPress={() => void enrollment?.save()} />}
      {state.phase === "captured" && <Action label="Record again" icon="refresh-outline" onPress={() => void enrollment?.listen()} />}
      {state.phase === "captured" && <Action label="Discard" onPress={() => enrollment?.discard()} />}
      {state.phase === "saving" && <Note>Saving your voice…</Note>}
      {state.phase === "removing" && <Note>Removing your voice profile…</Note>}
      {state.phase === "idle" && state.profile?.enrolled && <Action label="Forget my voice" icon="trash-outline" disabled={busy} onPress={() => void enrollment?.remove()} />}
    </View>
    {!!state.error && <Message text={state.error} />}
    {!state.error && !!state.notice && <Note>{state.notice}</Note>}
  </Panel>
}

/** Something to read, so no one freezes wondering what to say; any speech serves as well. */
const READING = "I am recording my voice so Berry can tell my words from other people's. Most mornings I check my calendar, answer a few messages and plan the one piece of work that matters most. When a meeting starts, I like to agree on the goal first and write down who will do what, and by when."

const local = themedStyles(() => ({
  passage: { color: color.ink, fontSize: 15, lineHeight: 22, paddingVertical: 6 },
  meter: { gap: 6, paddingVertical: 4 },
  level: { height: 6, borderRadius: 3, backgroundColor: color.accent, minWidth: 6 },
  clock: { color: color.inkSecondary, fontSize: 12, fontVariant: ["tabular-nums"] },
}))
