import { RtcCallMedia } from "./rtc-media.ts"
import type { CallMedia, CallSignal } from "./call-media-port.ts"

export async function callMedia(iceServers: RTCIceServer[], send: (signal: CallSignal) => void, fail: (error: Error) => void): Promise<CallMedia> {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia) throw new Error("Calls require microphone access in a secure window.")
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
  try {
    return new RtcCallMedia(new RTCPeerConnection({ iceServers }), stream, send, remote => {
      const audio = new Audio()
      audio.srcObject = remote
      void audio.play().catch(() => fail(new Error("Audio playback was blocked. Please call again and allow audio.")))
      return () => { audio.pause(); audio.srcObject = null }
    }, fail)
  } catch (error) { for (const track of stream.getTracks()) track.stop(); throw error }
}
