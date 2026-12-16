import type {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {isObject} from '../../utils/object.ts'
import type {Embedding} from '../../runtime/models/embedding.ts'
import {Model} from './model.ts'
import type {ModelAccess} from './access.ts'
import type {ModelFunding} from './funding.ts'
import type {Logger} from '../../utils/log.ts'

type Operation = (configuration: Readonly<Record<string, Value>>, access: ModelAccess, send: typeof fetch, log?: Logger, admit?: ModelFunding) =>
  {readonly embedding?: Embedding; binding(id: string): Model['binding']}

// The host captures one selection and its payer. The adapter binds that model's protocol.
export function modelProvider(provider: string, operations: Partial<Record<Model['kind'], Operation>>) {
  return (configuration: Content, access: ModelAccess, send: typeof fetch, log?: Logger, admit?: ModelFunding) => {
    const selected = configuration.value
    if (!isObject(selected)) throw new Error('Expected a selected model')
    const {id, kind = 'generation', ...settings} = selected
    if (typeof id !== 'string' || !id.trim()) throw new Error('Expected a model binding identity')
    if (typeof kind !== 'string' || !Object.hasOwn(operations, kind)) throw new Error('Unsupported model operation: ' + provider)
    if (typeof settings.model !== 'string' || !settings.model.trim()) throw new Error('Expected a model identity')
    const operation = kind as Model['kind']
    const adapter = operations[operation]!(settings, access, send, log, admit)
    return new Model(provider, settings.model, operation, adapter.binding(id), adapter.embedding ? {embedding: adapter.embedding} : {})
  }
}
