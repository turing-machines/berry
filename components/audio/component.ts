import {componentDescriptor} from "../descriptor.ts"
import {fileURLToPath} from 'node:url'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {NativeAudioComponent, type AudioConfiguration} from './native-component.ts'
import {AudioHelper} from './helper.ts'

export class WindowsAudioComponent extends NativeAudioComponent {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  constructor(host: ComponentHost, installation: ComponentRecord) {
    const configuration = installation.selection?.configuration ?? WindowsAudioComponent.package.defaults
    validateValue(configuration, WindowsAudioComponent.package.configuration!)
    const helper = fileURLToPath(new URL('./wasapi.exe', import.meta.url))
    super(installation.id, configuration as AudioConfiguration, new AudioHelper({command: helper, args: [], files: [helper],
      platform: 'win32', description: 'Windows WASAPI host audio', sharing: 'shared'}, host.environment))
  }
}
