import type {ProviderAuthentication} from '../adapters/models/connection.ts'
import type {ModelSource} from './model-settings.ts'

export type Connection = Readonly<{id: string; label: string; kind: 'key' | 'chatgpt' | 'environment'; active: boolean}>
export type Connections = Pick<ModelSource, 'connected' | 'reason'> & Omit<ProviderAuthentication, 'key'> & {revision: string; items: Connection[]}
export type ConnectionChange = {action: 'add' | 'replace' | 'rename' | 'activate' | 'remove'; id?: string; label?: string; value?: string}
