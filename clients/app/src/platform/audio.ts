export {BrowserAudio as AudioUse} from '../../../shared/browser-audio.ts'
export const audioSupported = () => typeof RTCPeerConnection !== 'undefined' && !!globalThis.navigator?.mediaDevices?.getUserMedia
