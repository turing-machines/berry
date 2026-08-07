import { invariant } from '../core/fault.ts'
import type { HeadChange } from '../core/head.ts'
import type { HeadName } from '../core/block.ts'

export function composeChanges(source: HeadChange, effects: readonly HeadChange[]): readonly HeadChange[] {
  const result = new Map<HeadName, HeadChange>([[source.name, source]])
  for (const effect of effects) {
    const prior = result.get(effect.name)
    if (prior === undefined) {
      result.set(effect.name, effect)
      continue
    }
    invariant(prior.create === undefined && effect.create === undefined, 'head_change_conflict')
    invariant(prior.advance === undefined || effect.advance === undefined, 'head_change_conflict')
    result.set(effect.name, Object.freeze({
      name: effect.name,
      ...(prior.advance === undefined ? {} : { advance: prior.advance }),
      ...(effect.advance === undefined ? {} : { advance: effect.advance }),
      ...((prior.enqueue?.length ?? 0) + (effect.enqueue?.length ?? 0) === 0
        ? {}
        : { enqueue: [...prior.enqueue ?? [], ...effect.enqueue ?? []] }),
      ...((prior.interrupt === true || effect.interrupt === true) ? { interrupt: true } : {}),
      ...((prior.close === true || effect.close === true) ? { close: true } : {}),
    }))
  }
  return Object.freeze([...result.values()])
}
