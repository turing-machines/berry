import {fileURLToPath} from 'node:url'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {NativeAudioComponent, audioConfigurationSchema, type AudioConfiguration} from './native-component.ts'
import {AudioHelper} from './helper.ts'

export class WindowsAudioComponent extends NativeAudioComponent {
  static readonly package = {id: 'windows-audio', revision: '2', dependencies: [], capabilities: ['{id}.devices', '{id}.capture'],
    presentation: {name: 'Berry Windows Audio', description: 'Discover and use Windows WASAPI input devices. Each selected device owns its finite capture; discovery never records.', publisher: 'Berry', version: '2', family: 'audio'},
    defaults: {endpoints: [], maxSamples: 240000}, configuration: audioConfigurationSchema}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    const configuration = installation.selection?.configuration ?? WindowsAudioComponent.package.defaults
    validateValue(configuration, WindowsAudioComponent.package.configuration)
    const helper = fileURLToPath(new URL('./wasapi.exe', import.meta.url))
    super(installation.id, configuration as AudioConfiguration, new AudioHelper({command: helper, args: [], files: [helper],
      platform: 'win32', description: 'Windows WASAPI host audio', sharing: 'shared'}, host.environment))
  }
}
