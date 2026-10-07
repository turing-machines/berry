// This profile has no native media supplier. Importing the class does not open IO.
export {BrowserAudio as AudioUse} from '../../../shared/browser-audio.ts'
export const audioSupported = () => false
