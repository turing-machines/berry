import {serviceURL} from '../../http/service-url.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {validSecretName} from '../../../utils/secret-name.ts'

// Configuration identifies a remote offer and a custody reference. Its bytes
// are operator input and are never supplied by the routine requesting speech.
export function modelServerSelection(configuration: unknown) {
  if (typeof configuration !== 'string' || configuration.length > 16384) throw new Error('Set BERRY_MODEL_SERVER to the selected model server configuration')
  let value: unknown
  try {value = JSON.parse(configuration)} catch {throw new Error('Invalid model server configuration JSON')}
  if (!isObject(value) || !hasKeys(value, ['url', 'model', 'revision', 'secret']) || typeof value.url !== 'string'
    || typeof value.model !== 'string' || !value.model.trim() || value.model.length > 512
    || typeof value.revision !== 'string' || !value.revision.trim() || value.revision.length > 512
    || typeof value.secret !== 'string' || !validSecretName(value.secret))
    throw new Error('Model server configuration requires url, model, revision and a credential name')
  return {url: serviceURL(value.url), model: value.model, revision: value.revision, secret: value.secret}
}
