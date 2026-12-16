import {nameSchema as key} from './name.ts'
import {Content} from '../memory/content.ts'

// Source captures the descriptor. The host supplies its binding only to
// linked programs. Neither contract accepts a namespace from the author.
const version = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER} as const
const entry = {type: 'object', properties: {key, version, value: {}}, required: ['key', 'version', 'value'], additionalProperties: false} as const
const read = {type: 'object', properties: {key}, required: ['key'], additionalProperties: false} as const
const written = {type: 'object', properties: {version}, required: ['version'], additionalProperties: false} as const
const cas = {type: 'object', properties: {key, expectedVersion: version, value: {}}, required: ['key', 'expectedVersion', 'value'], additionalProperties: false} as const
const casResult = {type: 'object', properties: {committed: {type: 'boolean'}, entry}, required: ['committed', 'entry'], additionalProperties: false} as const

export const stateOperations = [
  {id: 'state_read', description: 'Read a key and its version in this session.', input: read, output: entry},
  {id: 'state_write', description: 'Replace a key in this session if its version still matches.', input: entry, output: written},
  {id: 'state_cas', description: 'Atomically compare-and-swap a key at expectedVersion, returning {committed, entry} with the live entry on mismatch.', input: cas, output: casResult},
].map(operation => {
  const requirement = new Content({kind: operation.id}, 1024)
  return {...operation, requirement}
})
