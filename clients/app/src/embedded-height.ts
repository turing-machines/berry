import {useCallback, useState} from 'react'

// An embedded document (a UI surface, a diagram) reports its height only after
// it loads. Mounting it again, as a conversation pages its window or reopens,
// starts at the height it last reported, so the feed keeps its size instead of
// growing and shrinking under the reader. Bounded: the oldest heights go first.
const heights = new Map<string, number>(), limit = 512

export function useEmbeddedHeight(key: string, initial: number): readonly [number, (height: number) => void] {
  const [height, setHeight] = useState(() => heights.get(key) ?? initial)
  const report = useCallback((value: number) => {
    heights.delete(key)
    heights.set(key, value)
    if (heights.size > limit) heights.delete(heights.keys().next().value!)
    setHeight(value)
  }, [key])
  return [height, report] as const
}
