import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio"
import { concatFloat, level, monoOf, pcm16FromFloat, resample, SPEECH_RATE } from "./pcm.ts"
import type { VoiceCapture } from "./voice-capture-port.ts"

/** The device's microphone as raw samples through the platform's audio stream (Android's AudioRecord, iOS's audio
 * engine), mono and at the speech rate, up to the bound or the person's stop. A file recorder on Android writes no
 * linear PCM, which once left every phone without a voice profile; the stream hands over the samples themselves. */
export const captureVoice: VoiceCapture = async ({ seconds, signal, onLevel }) => {
  const permission = await requestRecordingPermissionsAsync()
  if (!permission.granted) throw new DOMException("denied", "NotAllowedError")
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
  // The rate asked for is a wish: a device that cannot deliver it streams its own, brought to the speech rate here.
  const stream = new AudioModule.AudioStream({ sampleRate: SPEECH_RATE, channels: 1, encoding: "float32" })
  const chunks: Float32Array[] = []
  let rate = SPEECH_RATE, heard = 0
  try {
    await new Promise<void>((resolve, reject) => {
      const done = (): void => { signal.removeEventListener("abort", done); subscription.remove(); resolve() }
      const subscription = stream.addListener("audioStreamBuffer", buffer => {
        rate = buffer.sampleRate
        const mono = monoOf(new Float32Array(buffer.data), buffer.channels)
        chunks.push(mono)
        heard += mono.length
        onLevel?.(level(mono), heard / rate * 1000)
        if (heard >= seconds * rate) done()
      })
      signal.addEventListener("abort", done, { once: true })
      if (signal.aborted) { done(); return }
      stream.start().catch((error: unknown) => { signal.removeEventListener("abort", done); subscription.remove(); reject(error) })
    })
  } finally {
    stream.stop()
    stream.release()
  }
  const samples = concatFloat(chunks)
  return pcm16FromFloat(resample(samples.subarray(0, Math.min(samples.length, seconds * rate)), rate, SPEECH_RATE))
}
