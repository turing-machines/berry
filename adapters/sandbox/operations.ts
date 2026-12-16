import {resultObject} from '../../runtime/linking/contract.ts'

const identity = {type: 'string', minLength: 1}
const fields = {id: identity, execution: identity, template: identity, status: {enum: ['starting', 'running', 'stopped', 'deleted']}}
export const sandboxReference = {type: 'object', required: ['id', 'execution'], properties: fields, additionalProperties: false} as const

const selected = {type: 'object', additionalProperties: false, required: ['sandbox'], properties: {sandbox: sandboxReference}}
const output = resultObject(fields)
export const sandboxOperations = [
  {id: 'sandbox.create', description: 'Start a paid sandbox from an accepted Template. The session owns the returned Computer and releases it when it ends.',
    input: {type: 'object', additionalProperties: false, required: ['template'], properties: {template: identity}}, output},
  {id: 'sandbox.stop', description: 'Stop compute for this session-owned sandbox. Its logical identity remains available for resume.', input: selected, output},
  {id: 'sandbox.resume', description: 'Start a new paid execution of this stopped session-owned sandbox. Use the returned Computer for subsequent commands.', input: selected, output},
  {id: 'sandbox.delete', description: 'Release compute and delete this session-owned sandbox.', input: selected, output},
] as const
