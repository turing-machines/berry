import { A_CONST, fromA } from './cycle-a.js'

/**
 * B is evaluated FIRST (A imported it before finishing). At this moment:
 *   - `fromA` is already callable — function declarations are hoisted and
 *     initialized during linking,
 *   - `A_CONST` is in its TDZ — touching it here throws.
 * The line below proves both, and turns the classic mystery into a fact.
 */
export const readBAtTopLevel = (() => {
  const canCall = typeof fromA === 'function' ? fromA() : 'not yet'
  let constState
  try {
    constState = A_CONST
  } catch (e) {
    constState = `TDZ (${e.constructor.name})`
  }
  return { functionFromA: canCall, constFromA: constState }
})()

export const fromB = () => 'B'
