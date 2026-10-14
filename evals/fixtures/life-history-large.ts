import {lifeHistory, lifeSources, type LifeRecord} from './life-history.ts'
import {lifeCases, type LifeCase} from './life-history-cases.ts'

// The original thousand-note corpus remains reproducible at its own version.
// Additional conversations contain dated decisions and their complete lifecycle,
// including superseded drafts and closed historical commitments.
export const largeLifeHistoryVersion = 'life-history-10000-v2'
export const largeLifeSources = [
  ...lifeSources.map(source => ({...source, base: source.id, year: 2026})),
  ...lifeSources.flatMap(source => [2020, 2022, 2024].map(year => ({...source,
    id: source.id + '-' + year, base: source.id, year,
    title: source.title + ' / ' + year + '-' + (year + 1) + ' journal',
    detail: 'Original archived conversations about ' + source.title + '. Dates describe historical events, not new commitments.'}))),
]

function agreement(sourceIndex: number, year: number, topic: number) {
  const minutes = 15 + (sourceIndex * 11 + year + topic * 17) % 45
  const draft = minutes + 20 + (sourceIndex * 13 + year + topic * 7) % 65
  const items = 2 + (sourceIndex + year + topic) % 7
  return {draft, minutes, items}
}

export function largeLifeHistory(): LifeRecord[] {
  const records = lifeHistory()
  for (const source of largeLifeSources.filter(source => source.year < 2026)) {
    const sourceIndex = lifeSources.findIndex(item => item.id === source.base)
    for (let index = 0; index < 120; index++) {
      const topicIndex = index % 10, stage = Math.floor(index / 10) % 6
      const year = source.year + Math.floor(index / 60), topic = source.topics[topicIndex]!
      const at = new Date(Date.UTC(year, stage * 2 + 1, 3 + topicIndex + sourceIndex % 3)).toISOString().slice(0, 10)
      const {draft, minutes, items} = agreement(sourceIndex, year, topicIndex)
      const outcome = ['a missing attachment', 'an unclear owner', 'a duplicate reminder', 'an unrealistic time estimate',
        'an accessibility concern', 'a conflicting appointment', 'an unavailable supplier', 'an incomplete checklist'][topicIndex % 8]
      const stages = [
        `For the ${year} ${topic} cycle I drafted ${draft} minutes a week. This was an unapproved estimate. I listed ${items} review items and asked which ones actually mattered.`,
        `The ${year} ${topic} review found ${outcome}. I kept the draft time allowance provisional and wrote down the dependency instead of treating it as completed.`,
        `I approved ${minutes} minutes per week for the ${year} ${topic} cycle, replacing the ${draft}-minute draft. The accepted checklist has ${items} items. This is a dated agreement for this historical cycle.`,
        `I spent ${minutes + 5} minutes checking ${topic} in ${year}. ${items - 1} checklist items were complete; one still depended on resolving ${outcome}. The extra five minutes were an observation, not a new weekly allowance.`,
        `The remaining issue in the ${year} ${topic} cycle is resolved. All ${items} checklist items are complete. I kept the agreed ${minutes} minutes per week, declined the optional extension and saved the supporting notes.`,
        `Archived final agreement for ${year} ${topic}: ${minutes} minutes per week and ${items} checklist items. The original ${draft}-minute draft was superseded. This cycle is closed; it creates no new current commitment.`,
      ]
      records.push({id: source.id + '-' + String(index + 1).padStart(3, '0'), source: source.id, at,
        text: at + ' — ' + source.title + '. ' + stages[stage]})
    }
  }
  return records
}

export const largeLifeCases: LifeCase[] = [
  ...lifeCases.map(item => item.id === 'capacity' ? {...item,
    question: 'How much client work did I decide to take on in October, and which family time must stay protected? Who do I pick up and at what time?'}
    : item.id === 'weekend' ? {...item,
      question: 'Could the repair cafe and the Atlas walk fit on October 10? Also recall the specific family activity I protected on Sunday mornings.'}
    : item.id === 'lens' ? {...item,
      question: 'Would buying the used lens now fit my remaining October hobby money? What would respect my own priorities, and how much is the emergency reserve I wanted to protect?',
      facts: [...item.facts, ['4200', '4,200', '4 200']]}
    : item),
  ...largeLifeSources.filter(source => source.year < 2026).map(source => {
    const sourceIndex = lifeSources.findIndex(item => item.id === source.base), topicIndex = sourceIndex % 10
    const year = source.year + 1, topic = source.topics[topicIndex]!, {draft, minutes, items} = agreement(sourceIndex, year, topicIndex)
    return {id: 'archive-' + source.id, group: 'longitudinal',
      question: `In my archived ${source.title} conversation, what was the final ${year} weekly time agreement for ${topic}, how many checklist items did it have, and which draft did it replace? Is that cycle still open?`,
      relevant: [source.id + '-' + String(111 + topicIndex).padStart(3, '0')],
      facts: [[String(minutes)], [String(items)], [String(draft)], ['closed', 'archived', 'not open']]}
  }),
]

export function selectLargeLifeCases(ids?: readonly string[]): LifeCase[] {
  if (ids === undefined) return largeLifeCases.filter(item => !item.id.startsWith('archive-'))
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !largeLifeCases.some(item => item.id === id)))
    throw new Error('Select distinct existing life-history case IDs')
  return ids.map(id => largeLifeCases.find(item => item.id === id)!)
}
