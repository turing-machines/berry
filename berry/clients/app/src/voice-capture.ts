import { concatFloat, level, pcm16FromFloat, resample, SPEECH_RATE } from "./pcm.ts"
import type { VoiceCapture } from "./voice-capture-port.ts"
import { microphoneConstraints, RECORDING_CAPTURE } from "./call-media-port.ts"
import { shellOf } from "./shell.ts"

/** The browser's microphone through the audio graph at the speech rate: a frame at a time, no playback of
 * one's own voice, the level of each frame for the meter, and the sound ends with the bound or the person's stop. */
export const captureVoice: VoiceCapture = async ({ seconds, signal, onLevel }) => {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia) throw new Error("Recording your voice requires microphone access in a secure window.")
  // The voice is taken through the same processing a recording takes it through, so the profile matches what it
  // will be compared with: the desktop's echo-cancelled microphone, elsewhere the room as it sounds.
  const audio = shellOf()?.systemAudio === true ? { echoCancellation: "all", noiseSuppression: false, autoGainControl: false } as unknown as MediaTrackConstraints
    : microphoneConstraints(RECORDING_CAPTURE)
  const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false })
  const Context = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (Context === undefined) { for (const track of stream.getTracks()) track.stop(); throw new Error("This browser cannot record your voice.") }
  const context = new Context({ sampleRate: SPEECH_RATE })
  const chunks: Float32Array[] = []
  let held = 0
  const limit = Math.ceil(seconds * context.sampleRate)
  try {
    if (context.state === "suspended") await context.resume()
    const source = context.createMediaStreamSource(stream)
    const processor = context.createScriptProcessor(4096, 1, 1)
    const silent = context.createGain()
    silent.gain.value = 0
    await new Promise<void>(resolve => {
      const done = () => { signal.removeEventListener("abort", done); processor.onaudioprocess = null; processor.disconnect(); source.disconnect(); silent.disconnect(); resolve() }
      signal.addEventListener("abort", done, { once: true })
      processor.onaudioprocess = event => {
        if (held >= limit) return
        const frame = new Float32Array(event.inputBuffer.getChannelData(0))
        chunks.push(frame)
        held += frame.length
        onLevel?.(level(frame), held / context.sampleRate * 1000)
        if (held >= limit) done()
      }
      source.connect(processor)
      processor.connect(silent)
      silent.connect(context.destination)
    })
  } finally {
    for (const track of stream.getTracks()) track.stop()
    await context.close().catch(() => undefined)
  }
  const heard = concatFloat(chunks).subarray(0, Math.min(held, limit))
  return pcm16FromFloat(resample(heard, context.sampleRate, SPEECH_RATE))
}
