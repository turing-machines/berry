import {fileURLToPath} from 'node:url'
import {AudioHelper, type AudioProgram} from './helper.ts'
import {systemEnvironment} from '../secrets/environment.ts'
import {NativeAudioInputs, type AudioConfiguration} from './inputs.ts'

const file = (name: string) => fileURLToPath(new URL('./' + name, import.meta.url))
const windows = file('wasapi.exe'), mac = file('runtime/avfoundation'), alsa = file('alsa.py'), python = '/usr/bin/python3'
const programs: Readonly<Record<string, AudioProgram>> = {
  'windows-audio': {command: windows, args: [], files: [windows], platform: 'win32', description: 'Windows WASAPI host audio', sharing: 'shared'},
  'avfoundation-audio': {command: mac, args: [], files: [mac, file('avfoundation.swift')], platform: 'darwin', description: 'macOS AVFoundation host audio', sharing: 'shared'},
  'alsa-audio': {command: python, args: [alsa], files: [python, alsa], platform: 'linux', description: 'Linux ALSA host audio', sharing: 'unspecified'},
}

// Only an operator-selected built-in supplier can run a native program here.
// A package request carries no executable, credentials or ambient host variables.
export function platformAudio(environment: Readonly<Record<string, string | undefined>>, configuration: AudioConfiguration = {endpoints: [], maxSamples: 240000, recording: {maxSeconds: 300, segmentSamples: 48000}}) {
  const id = environment.BERRY_MICROPHONE
  if (id === undefined) return
  if (!Object.hasOwn(programs, id)) throw new Error('Unknown native microphone supplier: ' + id)
  const program = programs[id]!
  const variables = systemEnvironment(environment, ['HOME', 'USERPROFILE', 'ALSA_CONFIG_PATH'])
  return new NativeAudioInputs(id, configuration, new AudioHelper(program, variables))
}
