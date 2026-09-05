import { compareText } from "./text.ts"
/** Count in one pass; property names such as __proto__ remain ordinary keys. */
export const countValues = (values: Iterable<string>): Readonly<Record<string, number>> => {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return Object.fromEntries([...counts].sort(([left], [right]) => compareText(left, right)))
}
