import {fileURLToPath} from 'node:url'
import {componentDescriptor} from '../descriptor.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {NativeAudioComponent, type AudioConfiguration} from './native-component.ts'
import {AudioHelper} from './helper.ts'

export class AVFoundationAudioComponent extends NativeAudioComponent {
  static readonly package = componentDescriptor(new URL('./avfoundation-audio/package.yaml', import.meta.url))
  constructor(host: ComponentHost, installation: ComponentRecord) {
    const configuration = installation.selection?.configuration ?? AVFoundationAudioComponent.package.defaults
    validateValue(configuration, AVFoundationAudioComponent.package.configuration!)
    const helper = fileURLToPath(new URL('./runtime/avfoundation', import.meta.url))
    const source = fileURLToPath(new URL('./avfoundation.swift', import.meta.url))
    super(installation.id, configuration as AudioConfiguration, new AudioHelper({command: helper, args: [], files: [helper, source],
      platform: 'darwin', description: 'macOS AVFoundation host audio', sharing: 'shared'}, host.environment))
  }
}
