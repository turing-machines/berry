import type {Schema} from '../linking/contract.ts'
import type {Value} from '../memory/value.ts'
import type {PendingTool} from './tool-result.ts'

type EpochDecision = Readonly<{decision: string; rationale: string}>

// Anchored structured handoff merged incrementally across epoch transitions.
export type EpochHandoff = Readonly<{
  goal: string
  decisions: readonly EpochDecision[]
  open: readonly string[]
  rejected: readonly string[]
  next: string
}>

// Materialized prior-epoch working state. Layer 1 (directives) stays verbatim
// and is never rewritten by summarization. Layer 2a (ledger) is deterministic
// runtime fact. Layer 2b (handoff) carries structured reasoning continuity.
export type EpochState = Readonly<{
  epoch: number
  source: string
  through: string
  directives: readonly Value[]
  ledger: readonly Value[]
  handoff: EpochHandoff
  pending: readonly PendingTool[]
}>

const nonEmpty = {type: 'string', minLength: 1} as const
const str = {type: 'string'} as const

export const epochHandoffSchema: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['goal', 'decisions', 'open', 'rejected', 'next'],
  properties: {
    goal: nonEmpty,
    decisions: {type: 'array', items: {type: 'object', additionalProperties: false,
      required: ['decision', 'rationale'], properties: {decision: str, rationale: str}}},
    open: {type: 'array', items: str},
    rejected: {type: 'array', items: str},
    next: nonEmpty,
  },
}

export const epochStateSchema: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['epoch', 'source', 'through', 'directives', 'ledger', 'handoff', 'pending'],
  properties: {
    epoch: {type: 'integer', minimum: 1},
    source: nonEmpty,
    through: nonEmpty,
    directives: {type: 'array'},
    ledger: {type: 'array'},
    handoff: {type: 'object', required: ['goal', 'decisions', 'open', 'rejected', 'next']},
    pending: {type: 'array', items: {type: 'object', additionalProperties: false,
      required: ['id', 'binding'], properties: {id: nonEmpty, binding: nonEmpty}}},
  },
}

// Project materialized prior-epoch layers (Layer 1 verbatim directives,
// Layer 2a deterministic ledger, Layer 2b anchored handoff) into one wire
// payload. Portable turns in the active window replay natively as structured
// conversation turns without provider-signed reasoning state.
export function epochEvidence(epoch: EpochState | undefined): Value | null {
  if (!epoch) return null
  return {
    ...(epoch.directives.length && {pinnedUserDirectives: epoch.directives}),
    epoch: epoch.epoch,
    source: epoch.source,
    through: epoch.through,
    ...(epoch.ledger.length && {artifactLedger: epoch.ledger}),
    handoff: epoch.handoff,
    pending: epoch.pending,
  }
}
