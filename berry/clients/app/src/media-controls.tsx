import { Ionicons } from "@expo/vector-icons"
import { useEffect, useRef, useSyncExternalStore } from "react"
import type { StatePage } from "../../../server/wire.ts"
import { Pressable, Text, View } from "react-native"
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
 * row may leave with its screen and come back to the session still going; only the stop ends it. */
export function MediaControls({ callUrl, recordUrl, disabled, requests }: Readonly<{ callUrl: string; recordUrl: string; disabled: boolean; requests: NonNullable<StatePage["mediaRequests"]> }>) {
  const { session, error } = useSyncExternalStore(mediaSessions.subscribe, mediaSessions.snapshot)
  const dependencies = { socket: (url: string) => clientEnvironment.socket(url), media: callMedia }
  const server = recordUrl.replace(/\/record$/, "")
  const attempted = useRef(new Set<string>())
  useEffect(() => {
    if (disabled || session !== undefined) return
    const request = requests.find(request => !attempted.current.has(`${server}:${request.sessid}`))
    if (request === undefined) return
    attempted.current.add(`${server}:${request.sessid}`)
    mediaSessions.open(server, changed => request.kind === "call" ? new CallClient(callUrl, dependencies, changed, request.sessid) : new RecordingClient(recordUrl, dependencies, changed, request.sessid))
  }, [requests, disabled, session, server, callUrl, recordUrl])
  if (session === undefined) return <View style={styles.row}>
    {error !== undefined && <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{error}</Text>}
    <Pressable accessibilityRole="button" accessibilityLabel="Record" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new RecordingClient(recordUrl, dependencies, changed))}>
      <Ionicons name="recording-outline" size={18} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new CallClient(callUrl, dependencies, changed))}>
      <Ionicons name="call-outline" size={18} color={color.ink} />
    </Pressable>
  </View>
  return <LiveMediaRow />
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
