import type {Schema} from '../../../runtime/linking/contract.ts'

const nonnegative: Schema = {type: 'number', minimum: 0}
const providers: Schema = {type: 'array', items: {type: 'string'}}
const sort: Schema = {type: 'string', enum: ['price', 'throughput', 'latency']}
const threshold: Schema = {oneOf: [nonnegative, {type: 'object', properties: {
  p50: nonnegative, p75: nonnegative, p90: nonnegative, p99: nonnegative,
}, additionalProperties: false}]}

// This is the adapter's wire profile, not a model catalog. Model identities,
// limits, preferences and defaults remain declared by the host in YAML.
export const providerSchema: Schema = {type: 'object', properties: {
  order: providers, only: providers, ignore: providers,
  allow_fallbacks: {type: 'boolean'}, require_parameters: {const: true},
  data_collection: {type: 'string', enum: ['allow', 'deny']},
  zdr: {type: 'boolean'}, enforce_distillable_text: {type: 'boolean'},
  quantizations: {type: 'array', items: {type: 'string', enum: [
    'int4', 'int8', 'fp4', 'mxfp4', 'nvfp4', 'fp6', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32', 'unknown',
  ]}},
  sort: {oneOf: [sort, {type: 'object', properties: {by: sort, partition: {type: 'string', enum: ['model', 'none']}},
    required: ['by'], additionalProperties: false}]},
  preferred_min_throughput: threshold, preferred_max_latency: threshold,
  max_price: {type: 'object', properties: {prompt: nonnegative, completion: nonnegative, request: nonnegative, image: nonnegative},
    additionalProperties: false},
}, additionalProperties: false}

export function providerPreferences<T extends object>(configured: T) {
  return {allow_fallbacks: true, ...configured, require_parameters: true}
}

const duration: Schema = {type: 'integer', minimum: 1, maximum: 1800000}
export const streamTimeoutSchema: Schema = {type: 'object',
  description: 'Maximum provider silence in milliseconds; heartbeats do not renew it.',
  properties: {first_data_ms: duration, idle_ms: duration}, required: ['first_data_ms', 'idle_ms'], additionalProperties: false}

// Host composition materializes the effective schema before catalog admission,
// environment rendering and binding identity. A declared route restriction
// wins; the adapter still validates wire support independently before dispatch.
export function generationSettings(schema: Schema, interaction: 'request' | 'stream'): Schema {
  return {...schema, properties: {
    extra_body: {type: 'object', properties: {provider: providerSchema}, required: ['provider'], additionalProperties: false},
    ...(interaction === 'stream' ? {stream_timeout: streamTimeoutSchema} : {}),
    ...schema.properties as Readonly<Record<string, Schema>>,
  }}
}
