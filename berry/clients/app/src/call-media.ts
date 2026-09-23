import { RtcCallMedia } from "./rtc-media.ts"
import { CALL_CAPTURE, microphoneConstraints, type CallMedia, type CallSignal, type CaptureProfile } from "./call-media-port.ts"
import { shellOf } from "./shell.ts"

export async function callMedia(iceServers: RTCIceServer[], send: (signal: CallSignal) => void, fail: (error: Error) => void, capture: CaptureProfile = CALL_CAPTURE): Promise<CallMedia> {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia) throw new Error("Calls require microphone access in a secure window.")
  const played = capture.system && shellOf()?.systemAudio === true ? await systemSound() : undefined
  let stream: MediaStream
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: played === undefined ? microphoneConstraints(capture) : CANCELLED_MICROPHONE, video: false }) }
  catch (error) { for (const track of played?.getTracks() ?? []) track.stop(); throw error }
  const cancelled = played !== undefined && stream.getAudioTracks()[0]?.getSettings().echoCancellation as unknown === "all"
  if (played !== undefined && !cancelled) console.warn(`recording: the microphone does not cancel the computer's sound (echoCancellation ${String(stream.getAudioTracks()[0]?.getSettings().echoCancellation)}); the machine's echo check alone stands`)
  try {
    return new RtcCallMedia(new RTCPeerConnection({ iceServers }), stream, send, remote => {
      const audio = new Audio()
      audio.srcObject = remote
      void audio.play().catch(() => fail(new Error("Audio playback was blocked. Please call again and allow audio.")))
      return () => { audio.pause(); audio.srcObject = null }
    }, fail, played, cancelled)
  } catch (error) { for (const track of [...stream.getTracks(), ...played?.getTracks() ?? []]) track.stop(); throw error }
}

/** The microphone beside the computer's own sound: Chromium cancels every process's playback from it with the system
 * loopback as the reference (echoCancellation "all", Chromium 141+, Windows 11 and macOS 14.2+), so the speakers are not
 * recorded a second time as garbled words (desktop 2026-09-23: the loopback lane word for word, the microphone lane the
 * same passages as "The quicker is the impossible of classes"; "all" lowered the speakers in the microphone by 30-35 dB).
 * Gain control stays off: raising a quiet room raises what is left of the echo. Only where the loopback stands: without
 * it the microphone is the only way the computer's sound is heard at all. */
const CANCELLED_MICROPHONE = { echoCancellation: "all", noiseSuppression: false, autoGainControl: false } as unknown as MediaTrackConstraints

/** What the computer plays, from the shell's loopback: the display request carries a screen the shell requires and
 * this drops at once. Without it the microphone records alone; the computer's sound is an addition, never a refusal. */
async function systemSound(): Promise<MediaStream | undefined> {
  try {
    const shared = await navigator.mediaDevices.getDisplayMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: true })
    for (const track of shared.getVideoTracks()) { track.stop(); shared.removeTrack(track) }
    if (shared.getAudioTracks().length > 0) return shared
    for (const track of shared.getTracks()) track.stop()
  } catch (error) {
    // The microphone records alone; the refusal is said in the shell's journal, never swallowed (desktop 2026-09-23:
    // a permission rule refused every loopback and the recording ran on the microphone without a word).
    console.warn(`recording: the computer's sound was not given: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`)
  }
  return undefined
}
