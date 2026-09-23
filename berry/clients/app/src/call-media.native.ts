import { mediaDevices, RTCPeerConnection } from "react-native-webrtc"
import { PermissionsAndroid, Platform } from "react-native"
import { RtcCallMedia } from "./rtc-media.ts"
import { CALL_CAPTURE, nativeMicrophoneConstraints, type CallMedia, type CallSignal, type CaptureProfile } from "./call-media-port.ts"

export async function callMedia(iceServers: RTCIceServer[], send: (signal: CallSignal) => void, fail: (error: Error) => void, capture: CaptureProfile = CALL_CAPTURE): Promise<CallMedia> {
  if (Platform.OS === "android" && await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) !== PermissionsAndroid.RESULTS.GRANTED) throw new Error("Allow microphone access in system settings to call Berry.")
  // The platform honours what it can of the profile; a phone gives no other app's sound, so the microphone is all.
  const stream = await mediaDevices.getUserMedia({ audio: nativeMicrophoneConstraints(capture) as unknown as boolean, video: false })
  try {
    // Native WebRTC owns its audio device; no HTML audio element is involved.
    return new RtcCallMedia(new RTCPeerConnection({ iceServers }) as unknown as globalThis.RTCPeerConnection,
      stream as unknown as MediaStream, send, () => () => {}, fail)
  } catch (error) { for (const track of stream.getTracks()) track.stop(); throw error }
}
