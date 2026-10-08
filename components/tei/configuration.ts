import {validateValue} from '../../machine/control/tool-definition.ts'
import {address, immutable} from '../../machine/memory/value.ts'
import type {EmbeddingDescriptor} from '../../machine/models/descriptor.ts'
import {serviceURL} from '../../adapters/http/service-url.ts'

// The installed configuration declares the model. There is no global list of
// TEI models, and discovery never substitutes a currently served revision.
export type TEIConfiguration = Readonly<{url: string; secret?: string; model: Readonly<{
  id: string; revision: string; runtime_version: string; runtime_revision: string; dtype: string; pooling: string;
  dimensions: number; pipeline_revision: string; query_prefix: string; document_prefix: string;
  max_inputs: number; max_input_bytes: number;
}>}>

const text = {type: 'string' as const}
export const teiConfiguration = {type: 'object' as const, properties: {
  url: {...text, description: 'Base URL of an independently managed Hugging Face TEI server, including an optional gateway mount path. HTTPS supports private networks and external providers; HTTP is restricted to loopback. Removing this connection does not stop the server.'},
  secret: {...text, description: 'Optional custody reference authorized for model:<installation ID>. Omit only for an intentionally unauthenticated endpoint.'},
  model: {type: 'object' as const, description: 'Explicit server/model declaration. Copy observed revisions from /info; never select latest automatically.', properties: {
    id: text, revision: {...text, description: 'Exact hexadecimal model_sha from TEI /info. A branch or model name is insufficient.'},
    runtime_version: text, runtime_revision: {...text, description: 'Exact hexadecimal TEI build sha from /info.'}, dtype: text, pooling: text,
    dimensions: {type: 'integer' as const, minimum: 1, maximum: 32768},
    pipeline_revision: {...text, description: 'Operator-owned immutable deployment/pipeline revision covering tokenizer, weights, default prompt, dense projection and runtime settings. /info cannot attest all of these. Change it whenever their meaning changes.'},
    query_prefix: {type: 'string' as const}, document_prefix: {type: 'string' as const},
    max_inputs: {type: 'integer' as const, minimum: 1, maximum: 128},
    max_input_bytes: {type: 'integer' as const, minimum: 1, maximum: 1048576},
  }, required: ['id', 'revision', 'runtime_version', 'runtime_revision', 'dtype', 'pooling', 'dimensions', 'pipeline_revision', 'query_prefix', 'document_prefix', 'max_inputs', 'max_input_bytes'], additionalProperties: false},
}, required: ['url', 'model'], additionalProperties: false}

export function readTEIConfiguration(value: unknown): TEIConfiguration {
  validateValue(value, teiConfiguration)
  const configuration = immutable(value) as TEIConfiguration, model = configuration.model
  if ([configuration.url, model.id, model.runtime_version, model.dtype, model.pooling, model.pipeline_revision, ...(configuration.secret === undefined ? [] : [configuration.secret])]
    .some(value => !value.trim() || value.length > 1024)
    || [model.revision, model.runtime_revision].some(value => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))
    || [model.query_prefix, model.document_prefix].some(value => value.length > 4096)) throw new Error('TEI requires bounded declarations and exact model/build revisions')
  if (configuration.model.max_inputs * configuration.model.dimensions > 1048576) throw new Error('TEI batch output exceeds the one-million-value allowance')
  return immutable({...configuration, url: serviceURL(configuration.url)})
}

export function teiDescriptor(component: string, configuration: TEIConfiguration): EmbeddingDescriptor {
  const {max_inputs, max_input_bytes, ...pipeline} = configuration.model
  const space = address({protocol: 'tei-openai-embeddings', normalization: 'l2', pipeline})
  return {connection: component + '-embedding', provider: component, id: pipeline.id, version: address(configuration.model),
    operation: 'embedding', interaction: 'request', input_modalities: ['text'], output_modalities: ['vector'],
    embedding: {space, dimensions: pipeline.dimensions, normalization: 'l2', purposes: ['query', 'document'], max_inputs, max_input_bytes},
    settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {}, pricing: null,
    source: 'Installed TEI pipeline declaration; server observations do not attest hidden deployment settings', observed_at: 'configuration'}
}
