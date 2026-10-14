import {componentDescriptor} from "../descriptor.ts"
import {fileURLToPath} from 'node:url'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {NativeAudioComponent, type AudioConfiguration} from './native-component.ts'
import {AudioHelper} from './helper.ts'

export class AlsaAudioComponent extends NativeAudioComponent {
  static readonly package = componentDescriptor(new URL("./alsa-audio/package.yaml", import.meta.url))
  constructor(host: ComponentHost, installation: ComponentRecord) {
    const configuration = installation.selection?.configuration ?? AlsaAudioComponent.package.defaults
    validateValue(configuration, AlsaAudioComponent.package.configuration!)
    const helper = fileURLToPath(new URL('./alsa.py', import.meta.url))
    const python = '/usr/bin/python3'
    super(installation.id, configuration as AudioConfiguration, new AudioHelper({command: python, args: [helper], files: [python, helper],
      platform: 'linux', description: 'Linux ALSA host audio', sharing: 'unspecified'}, host.environment))
  }
}
