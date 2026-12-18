import {resultObject} from '../../runtime/linking/contract.ts'
import {digestSchema} from '../../runtime/memory/reference.ts'
import {environmentSchema} from '../secrets/environment.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import {workspacePath} from '../workspace/workspace.ts'

const processInput = {type: 'string', maxLength: valuePageBytes, description: 'Up to ' + valuePageBytes + ' UTF-8 bytes.'} as const

export const maxObservationWait = 30000
const execWait = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
  description: 'Interactive/server yield wait in ms (capped at ' + maxObservationWait + '); omit for non-interactive commands.'}
const wait = {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
  description: 'Observation wait in ms (capped at ' + maxObservationWait + '). Keeps original deadline.'}

export const commandProperties = {
  command: {type: 'string', minLength: 1, pattern: '^[^\\u0000]+$', description: 'Executable name or path (e.g. git); invoke a shell explicitly for shell syntax.'},
  args: {type: 'array', items: {type: 'string', pattern: '^[^\\u0000]*$'}, description: 'Arguments array (e.g. ["status", "--short"]).'},
  cwd: workspacePath,
} as const

const terminalFields = {stdout: {type: 'string'}, stderr: {type: 'string'}, exitCode: {type: ['integer', 'null']},
  signal: {type: ['string', 'integer', 'null']}, timedOut: {type: 'boolean'}, truncated: {type: 'boolean'}} as const
const observation = resultObject({...terminalFields, process_id: digestSchema, cwd: {type: 'string'}, deadline: {type: 'integer'}, state: {type: 'string'}, cursor: {type: 'integer'}, more: {type: 'boolean'}})

export const commandContract = {
  id: 'computer.exec',
  description: 'Run an executable to completion in the workspace. For builds/tests/scripts, omit yield_time_ms and raise timeout (up to 900000 ms). Set yield_time_ms only for interactive stdin or background servers (continue via computer_write_stdin with process_id and cursor). Inspect exitCode and stderr. Not sandboxed.',
  input: {type: 'object', additionalProperties: false, required: ['command'], properties: {...commandProperties,
    environment: environmentSchema,
    application: {type: 'boolean', description: 'Supply BERRY_APPLICATION_SOCKET to a yielded HTTP server (requires yield_time_ms).'},
    stdin: processInput, timeout: {type: 'integer', minimum: 1, maximum: 900000,
      description: 'Lifetime in ms (default 30000, 120000 when yielded).'}, yield_time_ms: execWait},
    if: {required: ['application'], properties: {application: {const: true}}}, then: {required: ['yield_time_ms']}},
  output: {anyOf: [resultObject(terminalFields), observation]},
} as const

export const processInputContract = {
  id: 'computer.write_stdin',
  description: 'Continue the original process. Pass its last cursor as after to read new output. If only the final result is needed, set until to "exit" to wait once through the original deadline. For interactive output use yield_time_ms. Read further pages while more is true.',
  input: {type: 'object', additionalProperties: false, required: ['process_id'], properties: {
    process_id: digestSchema, after: {type: 'integer', minimum: 0, description: 'Output cursor returned by the previous observation. Zero reads from the beginning of retained output.'},
    until: {const: 'exit'},
    discard: {type: 'boolean', description: 'Release output bytes before after so long-lived protocol streams do not fill the output buffer.'},
    chars: processInput, end: {type: 'boolean', description: 'Close stdin.'}, terminate: {type: 'boolean', description: 'Stop the process and its owned children.'}, yield_time_ms: wait},
    if: {required: ['terminate'], properties: {terminate: {const: true}}}, then: {not: {anyOf: [{required: ['chars']}, {required: ['end']}]}}, not: {required: ['until', 'yield_time_ms']}},
  output: observation,
} as const
