import { createElement } from "react"

export type VideoTileProps = Readonly<{ uri: string; name?: string; onAspect?(aspect: number): void }>

/** The first frame of the clip fills its tile, the way a messenger shows a video; playback lives in the viewer. */
export function VideoTile({ uri, name, onAspect }: VideoTileProps) {
  return createElement("video", {
    src: uri, muted: true, playsInline: true, preload: "metadata", "aria-label": name ?? "Video attachment", tabIndex: -1,
    onLoadedMetadata: (event: { currentTarget: HTMLVideoElement }) => {
      const { videoWidth, videoHeight } = event.currentTarget
      if (videoWidth > 0 && videoHeight > 0) onAspect?.(videoWidth / videoHeight)
    },
    style: { display: "block", width: "100%", height: "100%", objectFit: "cover", background: "#000", pointerEvents: "none" },
  })
}
