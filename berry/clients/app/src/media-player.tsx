import { createElement, useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import { color } from "./theme"

export type MediaPlayerProps = Readonly<{ uri: string; mediaType: string; name?: string; autoplay?: boolean }>

/** Web and Desktop share the browser's codec, streaming and accessible controls. */
export function MediaPlayer({ uri, mediaType, name, autoplay = false }: MediaPlayerProps) {
  const ref = useRef<HTMLMediaElement>(null)
  const [failed, setFailed] = useState(false)
  const video = mediaType.startsWith("video/")
  useEffect(() => {
    const player = ref.current
    setFailed(false)
    const hide = () => { if (document.hidden) player?.pause() }
    document.addEventListener("visibilitychange", hide)
    return () => {
      document.removeEventListener("visibilitychange", hide)
      if (player) { player.pause(); player.removeAttribute("src"); player.load() }
    }
  }, [uri])
  return <View style={{ width: "100%", gap: 6 }}>
    {createElement(video ? "video" : "audio", {
      key: uri, ref, src: uri, controls: true, preload: "metadata", playsInline: true, autoPlay: autoplay,
      "aria-label": name ?? (video ? "Video attachment" : "Audio attachment"),
      onError: () => setFailed(true),
      onPlay: () => {
        setFailed(false)
        document.querySelectorAll<HTMLMediaElement>("audio,video").forEach(other => { if (other !== ref.current) other.pause() })
      },
      style: { display: "block", width: "100%", ...(video ? { maxHeight: "65vh", borderRadius: 10, background: "#000" } : { height: 40 }) },
    })}
    {failed && <Text accessibilityRole="alert" style={{ color: color.inkMuted, fontSize: 12 }}>This media could not play. Open the attachment to download it or try again.</Text>}
  </View>
}
