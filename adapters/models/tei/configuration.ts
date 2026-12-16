import {Contract} from '../../../runtime/linking/contract.ts'
import {Content} from '../../../runtime/memory/content.ts'
import {capture} from '../../../runtime/memory/value.ts'
import type {EmbeddingSpec} from '../../../runtime/models/embedding.ts'
import {serviceURL} from '../../http/service-url.ts'
import schema from './configuration.schema.json' with {type: 'json'}

// The installed configuration declares the model. There is no global list of
// TEI models, and discovery never substitutes a currently served revision.
export type TEIConfiguration = Readonly<{url: string; secret?: string; model: Readonly<{
  id: string; revision: string; runtime_version: string; runtime_revision: string; dtype: string; pooling: string;
  dimensions: number; pipeline_revision: string; query_prefix: string; document_prefix: string;
  max_inputs: number; max_input_bytes: number;
}>}>

const declaration = new Contract({input: schema}, 16384)

export function readTEIConfiguration(value: unknown): TEIConfiguration {
  const configuration = capture(value, 16384) as TEIConfiguration
  declaration.input(configuration)
  const model = configuration.model
  if ([configuration.url, model.id, model.runtime_version, model.dtype, model.pooling, model.pipeline_revision, ...(configuration.secret === undefined ? [] : [configuration.secret])]
    .some(value => !value.trim() || value.length > 1024)
    || [model.revision, model.runtime_revision].some(value => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))
    || [model.query_prefix, model.document_prefix].some(value => value.length > 4096)) throw new Error('TEI requires bounded declarations and exact model/build revisions')
  if (configuration.model.max_inputs * configuration.model.dimensions > 1048576) throw new Error('TEI batch output exceeds the one-million-value allowance')
  return Object.freeze({...configuration, url: serviceURL(configuration.url)})
}

export function teiEmbedding(configuration: TEIConfiguration): EmbeddingSpec {
  const {max_inputs, max_input_bytes, ...pipeline} = configuration.model
  const space = new Content({protocol: 'tei-openai-embeddings', normalization: 'l2', pipeline}, 16384).ref
  return {space, dimensions: pipeline.dimensions, normalization: 'l2', maxInputs: max_inputs, maxInputBytes: max_input_bytes}
}
