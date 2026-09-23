import type { Json } from "../utils/json.ts"

export type IceServer = Readonly<{ urls: string; username?: string; credential?: string }>
export type AudioRates = Readonly<{ input: number; output: number }>

/** Where inbound sound comes from: the person's microphone, or what their computer plays (its loopback), which a
 * desktop client sends beside the microphone so a call on that computer or a video playing on it is heard whole. */
export type AudioSource = "microphone" | "system"
export const AUDIO_SOURCES: readonly AudioSource[] = ["microphone", "system"]

export type MediaPeerOptions = Readonly<{
  onSignal: (message: Json) => void
  onAudio: (pcm16: Uint8Array, source: AudioSource) => void
  onClose: (error?: Error) => void
}>

/** Physical duplex audio. Signaling is interpreted only by the media adapter. */
export interface MediaPeer {
  readonly ready: Promise<void>
  signal(message: Json): Promise<void>
  configure(rates: AudioRates): void
  write(pcm16: Uint8Array): void
  cut(): void
  close(drain?: boolean): Promise<void>
  /** The road's counters since the peer opened, for the call's diagnostics; a loop-delay window resets on read. */
  stats?(): Readonly<Record<string, number>>
}

export interface MediaPeers {
  readonly iceServers: readonly IceServer[]
  create(options: MediaPeerOptions): MediaPeer
}
