import type {TEIConfiguration} from '../../adapters/models/tei/configuration.ts'

// Deliberately synthetic model and server. These values make no quality claim.
export const teiConfiguration: TEIConfiguration = {url: 'http://127.0.0.1:7777', model: {
  id: 'fixture/embedding', revision: 'a'.repeat(40), runtime_version: 'fixture', runtime_revision: 'b'.repeat(40),
  dtype: 'float32', pooling: 'mean', dimensions: 2, pipeline_revision: 'controlled-no-hidden-prompt',
  query_prefix: 'query: ', document_prefix: 'document: ', max_inputs: 4, max_input_bytes: 1024,
}}
export const teiInfo = {model_id: teiConfiguration.model.id, model_sha: teiConfiguration.model.revision,
  version: teiConfiguration.model.runtime_version, sha: teiConfiguration.model.runtime_revision, model_dtype: 'float32',
  model_type: {embedding: {pooling: 'mean'}}, auto_truncate: false, served_model_name: 'controlled-served-name', max_client_batch_size: 4}
export const teiResponse = {object: 'list', model: teiInfo.served_model_name,
  data: [{object: 'embedding', index: 1, embedding: [0, 1]}, {object: 'embedding', index: 0, embedding: [1, 0]}],
  usage: {prompt_tokens: 7, total_tokens: 7}}
