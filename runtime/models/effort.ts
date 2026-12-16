const effortLevels = Object.freeze(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const)
export type EffortLevel = typeof effortLevels[number]

const rank = new Map<string, number>(effortLevels.map((level, index) => [level, index]))

export function orderEffortLevels(values: Iterable<string>): readonly string[] {
  const unique = [...new Set(values)].filter(level => level.length > 0)
  unique.sort((a, b) => (rank.get(a) ?? effortLevels.length) - (rank.get(b) ?? effortLevels.length))
  return Object.freeze(unique)
}
