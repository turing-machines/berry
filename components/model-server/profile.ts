import type {ComponentProfile, ProfileCapability} from '../profile.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {serviceURL} from '../../adapters/http/service-url.ts'

function definition(value: unknown): {connection: string; model: string; revision: string} {
  if (!isObject(value) || !hasKeys(value, ['connection', 'model', 'revision'])
    || [value.connection, value.model, value.revision].some(item => typeof item !== 'string' || !item.length))
    throw new Error('Transcription capability requires a connection name, model ID and exact revision')
  return value as {connection: string; model: string; revision: string}
}

export class TranscriptionProfile implements ComponentProfile {
  static readonly id = 'inference.transcription.v1'
  readonly id = TranscriptionProfile.id
  validate(value: Json): void {definition(value)}
  credentials(value: Json, connections: Readonly<Record<string, Json>>) {
    const connection = connections[definition(value).connection]
    if (!isObject(connection) || typeof connection.secret !== 'string' || typeof connection.url !== 'string') throw new Error('Inference credential reference is unavailable')
    return [{name: connection.secret, destination: new URL(serviceURL(connection.url)).origin}]
  }
  async bind(scope: Readonly<{component: string; id: string; identity: string}>, value: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver, ready: () => Promise<void>): Promise<ProfileCapability> {
    const selected = definition(value), connection = connections[selected.connection]
    if (!isObject(connection) || !hasKeys(connection, ['url', 'secret']) || typeof connection.url !== 'string' || typeof connection.secret !== 'string')
      throw new Error('Inference connection requires {url, secret}; secret is a custody reference')
    const url = serviceURL(connection.url)
    const credential = await secrets.use(connection.secret, new URL(url).origin)
    const [{ModelServerClient}, {ModelServerTranscription}] = await Promise.all([import('./client.ts'), import('./transcription.ts')])
    const operation = new ModelServerTranscription(scope.component, scope.id,
      new ModelServerClient({url, secret: connection.secret}, secrets, credential.version), selected.model, selected.revision,
      {scope: scope.identity, ready})
    return {close: async () => operation.close(), value: operation}
  }
}
