import { Ionicons } from "@expo/vector-icons"
import { useEffect } from "react"
import { Text, View } from "react-native"
import { color } from "./theme"
import type { VideoTileProps } from "./video-tile"

/** Native tiles show the clip's name on a dark ground; the viewer owns decoding and playback. The ground is ready as
 * soon as it stands: it draws nothing of the source. */
export function VideoTile({ name, onReady }: VideoTileProps) {
  useEffect(() => { onReady?.() }, [onReady])
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: "#111", padding: 10 }}>
      <Ionicons name="videocam" size={26} color={color.overlayMuted} />
      {name !== undefined && <Text numberOfLines={2} style={{ color: color.overlayMuted, fontSize: 11, textAlign: "center" }}>{name}</Text>}
    </View>
  )
}
