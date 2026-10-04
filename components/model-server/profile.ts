import type {ComponentProfile} from '../profile.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {InferenceClient, InferenceRefusal} from './client.ts'
import {InferenceTranscription} from './transcription.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import type {Binding} from '../../machine/control/step.ts'
import type {ComponentInstance} from '../../machine/component.ts'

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
    return [{name: connection.secret, destination: new URL(connection.url).origin}]
  }
  bind(name: string, value: Json, connections: Readonly<Record<string, Json>>, secrets: SecretResolver, ready: () => Promise<void>): ComponentInstance<Binding> {
    const selected = definition(value), connection = connections[selected.connection]
    if (!isObject(connection) || !hasKeys(connection, ['url', 'secret']) || typeof connection.url !== 'string' || typeof connection.secret !== 'string')
      throw new Error('Inference connection requires {url, secret}; secret is a custody reference')
    const operation = new InferenceTranscription(new InferenceClient({url: connection.url, secret: connection.secret}, secrets), selected.model, selected.revision)
    return {value: {id: name, version: operation.version, tool: {
      definition: {name, description: 'Transcribe one finite audio segment with the selected exact local or remote model. Supply canonical base64 mono signed little-endian PCM16 at 16000 Hz, at most 15 seconds. Preserve the original audio; segment longer recordings in the composition. A refusal precedes inference; a missing response can leave computation uncertain and is never automatically replayed.',
        input: {type: 'object', properties: {pcm16: {type: 'string', description: 'Canonical base64 of the original PCM16 segment; 1..240000 samples.'}}, required: ['pcm16'], additionalProperties: false},
        output: {type: 'object', properties: {model: {type: 'string'}, revision: {type: 'string'}, samples: {type: 'integer'}, text: {type: 'string'}}, required: ['model', 'revision', 'samples', 'text'], additionalProperties: false}},
      async execute(input, call) {
        try {
          await ready()
          return {isError: false, content: await operation.transcribe((input as {pcm16: string}).pcm16, call.signal)}
        } catch (error) {
          if (!(error instanceof InferenceRefusal)) throw error
          return {isError: true, content: {error: error.message}}
        }
      },
    }}}
  }
}
