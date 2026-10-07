import {fileURLToPath} from 'node:url'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {NativeAudioComponent, audioConfigurationSchema, type AudioConfiguration} from './native-component.ts'
import {AudioHelper} from './helper.ts'

export class AlsaAudioComponent extends NativeAudioComponent {
  static readonly package = {id: 'alsa-audio', revision: '2', dependencies: [], capabilities: ['{id}.devices', '{id}.capture', '{id}.record'],
    presentation: {name: 'Berry Linux ALSA Audio', description: 'Discover explicit Linux ALSA inputs for finite capture and segmented recording. Requires Python 3 and libasound; plugin access and sharing remain ALSA-owned.', publisher: 'Berry', version: '2', family: 'audio'},
    defaults: {endpoints: [], maxSamples: 240000, recording: {maxSeconds: 300, segmentSamples: 48000}}, configuration: audioConfigurationSchema}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    const configuration = installation.selection?.configuration ?? AlsaAudioComponent.package.defaults
    validateValue(configuration, AlsaAudioComponent.package.configuration)
    const helper = fileURLToPath(new URL('./alsa.py', import.meta.url))
    const python = '/usr/bin/python3'
    super(installation.id, configuration as AudioConfiguration, new AudioHelper({command: python, args: [helper], files: [python, helper],
      platform: 'linux', description: 'Linux ALSA host audio', sharing: 'unspecified'}, host.environment))
  }
}
