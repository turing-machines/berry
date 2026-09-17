import { Platform } from "react-native"
import { AudioModule, AudioQuality, IOSOutputFormat, requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio"
import { File } from "expo-file-system"
import { wavToPcm16 } from "./pcm.ts"
import type { VoiceCapture } from "./voice-capture-port.ts"

/** The device's microphone through the platform recorder into a WAV file of linear PCM, read back once and
 * brought to the speech rate; the file is not kept. Android's recorder writes no linear PCM, so it says so. */
export const captureVoice: VoiceCapture = async ({ seconds, signal, onLevel }) => {
  if (Platform.OS === "android") throw new Error("Recording your voice is not available on Android yet. Use Berry on your computer or the web.")
  const permission = await requestRecordingPermissionsAsync()
  if (!permission.granted) throw new DOMException("denied", "NotAllowedError")
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
  const recorder = new AudioModule.AudioRecorder({
    extension: ".wav", sampleRate: 16_000, numberOfChannels: 1, bitRate: 256_000, isMeteringEnabled: true,
    ios: { outputFormat: IOSOutputFormat.LINEARPCM, audioQuality: AudioQuality.MAX, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
    android: { outputFormat: "default", audioEncoder: "default" },
  })
  await recorder.prepareToRecordAsync()
  recorder.record()
  const began = Date.now()
  const meter = setInterval(() => {
    const status = recorder.getStatus()
    const decibels = typeof status.metering === "number" ? status.metering : -160
    onLevel?.(Math.min(1, Math.max(0, (decibels + 60) / 60)), Date.now() - began)
  }, 100)
  try {
    await new Promise<void>(resolve => {
      const done = () => { signal.removeEventListener("abort", done); clearTimeout(bound); resolve() }
      const bound = setTimeout(done, seconds * 1000)
      signal.addEventListener("abort", done, { once: true })
    })
  } finally {
    clearInterval(meter)
    await recorder.stop()
  }
  const uri = recorder.uri
  if (!uri) throw new Error("The recording could not be saved on this device.")
  const file = new File(uri)
  try { return wavToPcm16(await file.bytes()) }
  finally { try { file.delete() } catch { /* A temporary file the platform will clear. */ } }
}
