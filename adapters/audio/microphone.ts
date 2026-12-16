import {Device} from './device.ts'
import type {MicrophoneOperations} from './microphone-contract.ts'

// Device discovery preserves the published interface IDs of the audio adapter.
export const audioCaptureInterface = Object.freeze({name: 'berry.audio-capture', version: 1})
export const audioRecordingInterface = Object.freeze({name: 'berry.audio-recording', version: 1})

export abstract class Microphone extends Device {
  abstract readonly operations: MicrophoneOperations

  get interfaces() {
    return Object.freeze([...(this.operations.capture ? [audioCaptureInterface] : []),
      ...(this.operations.record ? [audioRecordingInterface] : [])])
  }
}
