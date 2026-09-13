import type { Json } from "../utils/json.ts"

export type IceServer = Readonly<{ urls: string; username?: string; credential?: string }>
export type AudioRates = Readonly<{ input: number; output: number }>

export type MediaPeerOptions = Readonly<{
  onSignal: (message: Json) => void
  onAudio: (pcm16: Uint8Array) => void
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
}

export interface MediaPeers {
  readonly iceServers: readonly IceServer[]
  create(options: MediaPeerOptions): MediaPeer
}
