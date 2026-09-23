import { Ionicons } from "@expo/vector-icons"
import { useEvent } from "expo"
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio"
import { useVideoPlayer, VideoView } from "expo-video"
import { useEffect, useState } from "react"
import { ActivityIndicator, AppState, Pressable, Text, View } from "react-native"
import { clientEnvironment } from "./client-environment.native.ts"
import { color } from "./theme"
import type { MediaPlayerProps } from "./media-player"

type Source = Readonly<{ uri: string; headers: Record<string, string> }>
const time = (value: number): string => Number.isFinite(value) ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}` : "0:00"
const Failure = () => <Text accessibilityRole="alert" style={{ color: color.inkMuted, fontSize: 12 }}>This media could not play. Open the attachment to download it or try again.</Text>

function useForeground(player: { pause(): void }) {
  useEffect(() => {
    const listener = AppState.addEventListener("change", state => { if (state !== "active") player.pause() })
    return () => listener.remove()
  }, [player])
}

function AudioPlayer({ source, name, autoplay }: { source: Source; name: string; autoplay: boolean }) {
  const player = useAudioPlayer(source)
  const status = useAudioPlayerStatus(player)
  const [width, setWidth] = useState(1)
  const [failed, setFailed] = useState(false)
  const [started, setStarted] = useState(false)
  useForeground(player)
  // A sound someone asked to hear plays once it is loaded: the tap that opened it was the gesture.
  useEffect(() => { if (autoplay && status.isLoaded && !started) { setStarted(true); player.play() } }, [autoplay, status.isLoaded, started, player])
  const seek = (seconds: number) => { void player.seekTo(Math.max(0, Math.min(status.duration, seconds))).catch(() => setFailed(true)) }
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}>
      <Pressable disabled={!status.isLoaded} accessibilityRole="button" accessibilityLabel={`${status.playing ? "Pause" : "Play"} ${name}`}
        onPress={() => {
          void (async () => {
            setFailed(false)
            if (status.playing) player.pause()
            else { if (status.didJustFinish || status.currentTime >= status.duration) await player.seekTo(0); player.play() }
          })().catch(() => setFailed(true))
        }} style={{ padding: 10 }}>
        {status.isBuffering ? <ActivityIndicator size="small" color={color.ink} /> : <Ionicons name={status.playing ? "pause" : "play"} size={20} color={color.ink} />}
      </Pressable>
      <Pressable accessibilityRole="adjustable" accessibilityLabel="Playback position" accessibilityValue={{ min: 0, max: Math.floor(status.duration), now: Math.floor(status.currentTime), text: `${time(status.currentTime)} of ${time(status.duration)}` }}
        accessibilityActions={[{ name: "increment", label: "Forward 15 seconds" }, { name: "decrement", label: "Back 15 seconds" }]}
        onAccessibilityAction={event => seek(status.currentTime + (event.nativeEvent.actionName === "increment" ? 15 : -15))}
        disabled={!status.isLoaded} onLayout={event => setWidth(Math.max(1, event.nativeEvent.layout.width))}
        onPress={event => seek(event.nativeEvent.locationX / width * status.duration)} style={{ flex: 1, height: 44, justifyContent: "center" }}>
        <View style={{ height: 4, backgroundColor: color.border, borderRadius: 2 }}><View style={{ height: 4, borderRadius: 2, backgroundColor: color.accent, width: `${Math.max(0, Math.min(100, status.duration ? status.currentTime / status.duration * 100 : 0))}%` }} /></View>
      </Pressable>
      <Text style={{ color: color.inkMuted, fontSize: 11 }}>{time(status.currentTime)} / {time(status.duration)}</Text>
    </View>
    {(failed || status.error) && <Failure />}
  </View>
}

function VideoPlayer({ source, name, autoplay }: { source: Source; name: string; autoplay: boolean }) {
  // A clip someone opened starts playing: opening it was the gesture.
  const player = useVideoPlayer(source, held => { if (autoplay) held.play() })
  const { status } = useEvent(player, "statusChange", { status: player.status })
  useForeground(player)
  return <View style={{ width: "100%", gap: 6 }}>
    <VideoView player={player} nativeControls contentFit="contain" accessibilityLabel={name} style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: 10, backgroundColor: "#000" }} />
    {status === "error" && <Failure />}
  </View>
}

/** Media uses the same account authority as files; native players own decoding and cleanup. */
export function MediaPlayer({ uri, mediaType, name, autoplay = false }: MediaPlayerProps) {
  const [source, setSource] = useState<Source>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    setFailed(false)
    void clientEnvironment.headers(uri).then(headers => { if (alive) setSource({ uri, headers }) }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [uri])
  if (failed) return <Failure />
  if (source?.uri !== uri) return <ActivityIndicator accessibilityLabel="Loading media" color={color.inkMuted} />
  return mediaType.startsWith("video/") ? <VideoPlayer key={uri} source={source} name={name ?? "Video attachment"} autoplay={autoplay} /> : <AudioPlayer key={uri} source={source} name={name ?? "Audio attachment"} autoplay={autoplay} />
}
