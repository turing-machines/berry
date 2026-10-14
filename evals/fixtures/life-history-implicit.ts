import {largeLifeCases} from './life-history-large.ts'
import type {LifeCase} from './life-history-cases.ts'

// The user makes an ordinary request, without being told to query memory.
// Labels remain evaluator-only, just as in the explicit cohort.
const cases = [
  {id: 'implicit-client-meeting', original: 'capacity', question: 'A client wants a recurring meeting every Wednesday at 15:00 in October. How should I respond while keeping my weekly commitments realistic?'},
  {id: 'implicit-launch-plan', original: 'send-newsletter', question: 'Draft the Cedar launch-email plan. What useful preparation can I do today, and what must wait?'},
  {id: 'implicit-lens-decision', original: 'lens', question: "I'm tempted by that used 35mm lens. Help me decide whether buying it this month fits my budget and priorities."},
] as const

export function selectImplicitLifeCases(ids?: readonly string[]): LifeCase[] {
  const selected = ids ?? cases.map(item => item.id)
  if (!selected.length || new Set(selected).size !== selected.length || selected.some(id => !cases.some(item => item.id === id)))
    throw new Error('Select distinct existing implicit life-history case IDs')
  return selected.map(id => {
    const item = cases.find(item => item.id === id)!, original = largeLifeCases.find(value => value.id === item.original)!
    return {...original, id: item.id, group: 'implicit-memory', question: item.question}
  })
}

export const implicitLifeCaseOrigins: Readonly<Record<string, string>> = Object.fromEntries(cases.map(item => [item.id, item.original]))
