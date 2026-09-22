import { Ionicons } from "@expo/vector-icons"
import { useState, useSyncExternalStore } from "react"
import type { StatePage } from "../../../server/wire.ts"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { CallClient } from "./call-client.ts"
import { RecordingClient } from "./recording-client.ts"
import { MediaSessionRow, styles, useElapsedSeconds } from "./media-session-row.tsx"
import { mediaSessions } from "./media-session-store.ts"
import { callMedia } from "./call-media"
import { audioRoute } from "./audio-route"
import { clientEnvironment } from "./client-environment"
import { color } from "./theme"

const noRoute = (): (() => void) => () => {}
const loud = (): boolean => true

/** The microphone lives in the chat header the way a messenger keeps it: one round button to place a call, one to
 * start a recording, and while either lasts the session's row. The session itself is the app's, not this row's: the
 * row may leave with its screen and come back to the session still going; only the stop ends it. A call or a
 * recording the machine asks for is an incoming call: it rings here, answered or declined by the person, never
 * placed by the phone on its own (2026-09-21: a voice line woken by a task's ending had the phone dial it, and the
 * person heard a call they never asked for). */
export function MediaControls({ callUrl, recordUrl, disabled, requests }: Readonly<{ callUrl: string; recordUrl: string; disabled: boolean; requests: NonNullable<StatePage["mediaRequests"]> }>) {
  const { session, error } = useSyncExternalStore(mediaSessions.subscribe, mediaSessions.snapshot)
  const [declined, setDeclined] = useState<readonly string[]>([])
  const dependencies = { socket: (url: string) => clientEnvironment.socket(url), media: callMedia }
  const server = recordUrl.replace(/\/record$/, "")
  if (session !== undefined) return <LiveMediaRow />
  const asked = disabled ? undefined : requests.find(request => !declined.includes(`${server}:${request.sessid}`))
  if (asked !== undefined) {
    const call = asked.kind === "call"
    const answer = (): void => { mediaSessions.open(server, changed => call ? new CallClient(callUrl, dependencies, changed, asked.sessid) : new RecordingClient(recordUrl, dependencies, changed, asked.sessid)) }
    return <View style={styles.row}>
      <Text numberOfLines={1} style={local.asking}>{call ? "Berry is calling" : "Berry asks to record"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={call ? "Answer Berry" : "Start the recording Berry asks for"} style={styles.round} onPress={answer}>
        <Ionicons name={call ? "call" : "recording"} size={18} color={color.ink} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Decline" style={styles.round} onPress={() => setDeclined([...declined, `${server}:${asked.sessid}`])}>
        <Ionicons name="close" size={18} color={color.ink} />
      </Pressable>
    </View>
  }
  return <View style={styles.row}>
    {error !== undefined && <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{error}</Text>}
    <Pressable accessibilityRole="button" accessibilityLabel="Record" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new RecordingClient(recordUrl, dependencies, changed))}>
      <Ionicons name="recording-outline" size={18} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new CallClient(callUrl, dependencies, changed))}>
      <Ionicons name="call-outline" size={18} color={color.ink} />
    </Pressable>
  </View>
}

/** The row of the media session that is going on, wherever a screen wants it; nothing while none is. */
export function LiveMediaRow() {
  const { session } = useSyncExternalStore(mediaSessions.subscribe, mediaSessions.snapshot)
  const seconds = useElapsedSeconds(session?.began)
  const speaker = useSyncExternalStore(audioRoute?.subscribe ?? noRoute, audioRoute?.speaker ?? loud)
  if (session === undefined) return null
  return <MediaSessionRow face={session.client} phase={session.phase} muted={session.muted} seconds={seconds} onMute={muted => mediaSessions.mute(muted)} onStop={() => mediaSessions.close()}
    {...(audioRoute ? { speaker, onSpeaker: audioRoute.choose } : {})} />
}

const local = StyleSheet.create({
  asking: { maxWidth: 160, color: color.ink, fontSize: 13 },
})
