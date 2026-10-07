import {address, immutable, type Json} from './memory/value.ts'
import type {StateCondition} from './history/state.ts'

// Reviews are disposable evidence over existing owners, never an update store
// or an authorization token. Each owner supplies its own compatibility evidence.
export type UpdateReview = Readonly<{review: string; update: Readonly<{
  owner: 'bundle' | 'component' | 'runtime' | 'execution'
  machineId: string
  generation: number
  activation: 'new-instances' | 'next-host-open' | 'restart' | 'continuation'
  conditions: readonly StateCondition[]
}>}>

export interface UpdateOwner<Request, Review extends UpdateReview, Result> {
  reviewUpdate(request: Request): Promise<Review>
  applyUpdate(request: Request, review: string): Promise<Result>
}

export function reviewUpdate(update: UpdateReview['update'], request: Json, evidence: Json): UpdateReview {
  return immutable({update, review: address({update, request, evidence})})
}

export function requireUpdateReview(expected: string, current: UpdateReview): void {
  if (expected !== current.review) throw new Error('The update review is stale or belongs to another change or machine; review again before applying. No selection was changed.')
}
