import {completedToolResultSchema, type CompletedToolResult} from './tool-result.ts'
import type {Value} from '../memory/value.ts'
import {diagnosticText} from '../../utils/schema-diagnostic.ts'
import {invalidFinalAnswer, outputLengthExceeded, unofferedTool} from './generation-result.ts'

// Facts available before the generation Call is admitted. Replay uses the
// original observation; concurrent work can consume the shared allowance.
export type TurnObservation = Readonly<{notifications: readonly CompletedToolResult[]; userInput?: readonly Value[];
  correction?: string | {readonly error: typeof outputLengthExceeded}; loopNotice?: string; remainingCalls?: number; remainingTimeMs?: number}>

export const turnObservationProperties = {
  userInput: {type: 'array', minItems: 1, items: {}},
  notifications: {type: 'array', items: completedToolResultSchema},
  correction: {oneOf: [diagnosticText, {type: 'object', required: ['error'], additionalProperties: false,
    properties: {error: {const: outputLengthExceeded}}}]},
  loopNotice: diagnosticText,
  remainingCalls: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER},
  remainingTimeMs: {type: 'integer', minimum: 0},
} as const

// A provider cutoff precedes acceptance of tool proposals and durable output,
// even if live observers saw text deltas. The shorter turn may still need tools.
export function responseCorrection(error: Value | undefined, message: Value | undefined, stream: boolean): TurnObservation['correction'] {
  if (error === outputLengthExceeded) return {error}
  if (typeof message === 'string' && message && (!stream && invalidFinalAnswer(error) || error === unofferedTool)) {
    return message.slice(0, diagnosticText.maxLength)
  }
}

// Select only the observation: its source can also carry checkpoint or private provider state.
export function turnObservation({notifications, userInput, correction, loopNotice, remainingCalls, remainingTimeMs}: TurnObservation): TurnObservation {
  return {notifications, ...(userInput && {userInput}), ...(correction && {correction}),
    ...(loopNotice && {loopNotice}),
    ...(remainingCalls !== undefined && {remainingCalls}),
    ...(remainingTimeMs !== undefined && {remainingTimeMs})}
}

// The current inference, tool admission and the inference that reads its result each cost a call.
export function finalAnswerOnly({correction, remainingCalls}: TurnObservation): boolean {
  return typeof correction === 'string' || remainingCalls !== undefined && remainingCalls < 3
}

export function turnNotice(observation: TurnObservation): string | undefined {
  const {notifications, userInput, correction, loopNotice, remainingCalls, remainingTimeMs} = observation
  if (!notifications.length && !userInput && !correction && !loopNotice && remainingCalls === undefined && remainingTimeMs === undefined) return undefined
  return JSON.stringify({...(userInput && {userInput}), ...(notifications.length && {toolResults: notifications}),
    ...(typeof correction === 'string' && {correctFinalAnswer: correction}),
    ...(typeof correction === 'object' && {previousResponse: correction.error,
      guidance: 'The previous response reached its output limit. No tool calls from that response were accepted. Preserve completed work. Return a shorter complete response. Keep each tool call small and self-contained.'}),
    ...(loopNotice && {repeatedCallNotice: loopNotice}),
    ...(finalAnswerOnly(observation) && {requiredResponse: 'Return the final answer now using the available results.'}),
    ...(remainingCalls !== undefined && {remainingCallsIncludingThisGeneration: remainingCalls}),
    ...(remainingTimeMs !== undefined && {remainingTimeMs})})
}
