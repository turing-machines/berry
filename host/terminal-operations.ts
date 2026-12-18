import {Refusal} from '../adapters/refusal.ts'
import {TerminalInputUncertain, terminalKeys} from '../adapters/terminal/control.ts'
import {terminalBounds} from '../adapters/terminal/size.ts'
import {failure} from '../runtime/control/outcome.ts'
import {valuePageBytes} from '../runtime/memory/value.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {resultObject} from '../runtime/linking/contract.ts'
import {Facilities} from './facilities.ts'
import type {SessionTerminals, TerminalObservation} from './session-terminals.ts'

export const terminalListId = 'terminal.list'
export const terminalOpenId = 'terminal.open'
export const terminalReadId = 'terminal.read'
export const terminalTypeId = 'terminal.type'
export const terminalCloseId = 'terminal.close'

type TerminalHostOps = Readonly<{
  terminals(): SessionTerminals | undefined
  requireGrant(sessionId: string, operation: string, signal: AbortSignal): Promise<void>
}>

const inputRecordSchema = resultObject({by: {enum: ['agent', 'person']}, at: {type: 'integer'}})

const screenSchema = resultObject({
  terminal_id: {type: 'string'},
  cwd: {type: 'string'},
  command: {type: 'string'},
  state: {type: 'string'},
  exitCode: {type: ['integer', 'null']},
  signal: {type: ['string', 'integer', 'null']},
  cols: {type: 'integer'},
  rows: {type: 'integer'},
  lines: {type: 'array', items: {type: 'string'}},
  x: {type: 'integer'},
  y: {type: 'integer'},
  cursor: {type: 'integer'},
  alternate: {type: 'boolean', description: 'true while a full-screen alternate-buffer TUI (less, vim, mc, htop) is active.'},
  title: {type: 'string'},
  held: {type: 'boolean', description: 'true when the human holds input focus (agent cannot type); false when the agent may type.'},
  input: inputRecordSchema,
}, ['terminal_id', 'cwd', 'command', 'state', 'cols', 'rows', 'lines', 'x', 'y', 'cursor', 'alternate', 'held'])

// Co-owned interactive PTY operations. Every terminal belongs to one session's
// SessionTerminals registry and arbitrates human vs agent input through terminalControl.
export function terminalOperations(host: TerminalHostOps): readonly (readonly [string, BindingDefinition])[] {
  const requireTerminals = (): SessionTerminals => {
    const terminals = host.terminals()
    if (!terminals) throw new Refusal('Interactive terminals are unavailable on this host')
    return terminals
  }

  return [
    Facilities.bind(terminalListId, {
      description: 'List open interactive PTY terminals belonging to this session, including whether the human currently holds input control.',
      input: {type: 'object', additionalProperties: false, properties: {}},
      output: resultObject({
        items: {type: 'array', items: resultObject({
          terminal_id: {type: 'string'},
          cwd: {type: 'string'},
          command: {type: 'string'},
          state: {type: 'string'},
          cols: {type: 'integer'},
          rows: {type: 'integer'},
          held: {type: 'boolean'},
          input: inputRecordSchema,
        }, ['terminal_id', 'cwd', 'command', 'state', 'cols', 'rows', 'held'])},
      }),
      executor: {observation: true, async execute(ctx) {
        try {
          await host.requireGrant(ctx.sessionId, terminalListId, ctx.signal)
          return {status: 'completed', value: await requireTerminals().listPtys(ctx.sessionId)}
        } catch (error) {return {status: 'failed', value: failure(error)}}
      }},
    }),

    Facilities.bind(terminalOpenId, {
      description: 'Start a background interactive PTY in this session’s workspace (defaulting to the user shell) and return its terminal_id and settled initial screen. The operator can attach to the same terminal and resize it.',
      input: {type: 'object', additionalProperties: false, properties: {
        cwd: {type: 'string', minLength: 1},
        command: {type: 'string', minLength: 1, pattern: '^[^\\u0000]+$'},
        args: {type: 'array', items: {type: 'string', pattern: '^[^\\u0000]*$'}},
        cols: {type: 'integer', minimum: terminalBounds.minCols, maximum: terminalBounds.maxCols, description: 'Initial width in columns.'},
        rows: {type: 'integer', minimum: terminalBounds.minRows, maximum: terminalBounds.maxRows, description: 'Initial height in rows.'},
      }},
      output: screenSchema,
      executor: {async execute(ctx) {
        const input = ctx.input as {cwd?: string; command?: string; args?: readonly string[]; cols?: number; rows?: number}
        try {
          await host.requireGrant(ctx.sessionId, terminalOpenId, ctx.signal)
          const {observation} = await requireTerminals().openPty(ctx.sessionId, {...input, settle: true}, ctx.signal)
          return {status: 'completed', value: observation}
        } catch (error) {return {status: 'failed', value: failure(error)}}
      }},
    }),

    Facilities.bind(terminalReadId, {
      description: 'Read the rendered virtual screen lines, cursor position, alternate-screen flag, process state and human-lease status of a session PTY terminal. Supply wait_ms (and optionally after) to wait for new output.',
      input: {type: 'object', additionalProperties: false, required: ['terminal_id'], properties: {
        terminal_id: {type: 'string', minLength: 1},
        after: {type: 'integer', minimum: 0, description: 'Optional cursor revision to wait past; defaults to current cursor when wait_ms > 0.'},
        wait_ms: {type: 'integer', minimum: 0, maximum: 10000, description: 'Wait up to this many ms for new output.'},
      }},
      output: screenSchema,
      executor: {observation: true, async execute(ctx) {
        const {terminal_id, after, wait_ms} = ctx.input as {terminal_id: string; after?: number; wait_ms?: number}
        try {
          await host.requireGrant(ctx.sessionId, terminalReadId, ctx.signal)
          const obs: TerminalObservation = await requireTerminals().readPty(ctx.sessionId, terminal_id, after, wait_ms ?? 0, ctx.signal)
          return {status: 'completed', value: obs}
        } catch (error) {return {status: 'failed', value: failure(error)}}
      }},
    }),

    Facilities.bind(terminalTypeId, {
      description: 'Send literal text (chars) and/or named keys (keys, e.g. ["Enter"], ["Control+C"], ["F10"]) to an open session PTY terminal when held is false, then return the updated screen. Must provide chars, keys, or both.',
      input: {
        type: 'object',
        additionalProperties: false,
        required: ['terminal_id'],
        anyOf: [{required: ['chars']}, {required: ['keys']}],
        properties: {
          terminal_id: {type: 'string', minLength: 1},
          chars: {type: 'string', minLength: 1, maxLength: valuePageBytes, description: 'Literal text to type, up to ' + valuePageBytes + ' UTF-8 bytes (no escape sequences).'},
          keys: {type: 'array', minItems: 1, maxItems: 32, items: {enum: terminalKeys}, description: 'Named keys to press after chars (e.g. ["Enter"], ["Control+D"]).'},
        },
      },
      output: screenSchema,
      executor: {async execute(ctx) {
        const {terminal_id, chars, keys} = ctx.input as {terminal_id: string; chars?: string; keys?: readonly string[]}
        try {
          await host.requireGrant(ctx.sessionId, terminalTypeId, ctx.signal)
          const obs = await requireTerminals().typePty(ctx.sessionId, terminal_id, {
            ...(chars !== undefined && {chars}),
            ...(keys !== undefined && {keys}),
          }, ctx.signal)
          return {status: 'completed', value: obs}
        } catch (error) {
          if (error instanceof TerminalInputUncertain) return {status: 'unknown', value: failure(error)}
          return {status: 'failed', value: failure(error)}
        }
      }},
    }),

    Facilities.bind(terminalCloseId, {
      description: 'Close an open interactive PTY terminal belonging to this session.',
      input: resultObject({terminal_id: {type: 'string', minLength: 1}}, ['terminal_id']),
      output: resultObject({terminal_id: {type: 'string'}, closed: {type: 'boolean'}}),
      executor: {async execute(ctx) {
        const {terminal_id} = ctx.input as {terminal_id: string}
        try {
          await host.requireGrant(ctx.sessionId, terminalCloseId, ctx.signal)
          const closed = await requireTerminals().closePty(ctx.sessionId, terminal_id)
          if (!closed) throw new Refusal('Unknown terminal: ' + terminal_id)
          return {status: 'completed', value: {terminal_id, closed: true}}
        } catch (error) {return {status: 'failed', value: failure(error)}}
      }},
    }),
  ]
}
