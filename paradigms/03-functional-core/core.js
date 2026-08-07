/**
 * The functional core: every decision this system makes, as one total
 * function. No I/O, no clock, no randomness, no throwing — a fault is a
 * VALUE, because a fault is a decision too.
 *
 *   decide(state, event) -> { state, effects }
 *
 * The effects are DATA. The core says what should happen; it never makes
 * it happen. That single move is what buys mock-free tests, replay, and
 * the ability to run the whole thing inside a simulator.
 */

export const initial = Object.freeze({
  phase: 'idle', // idle | waiting | done
  tools: {},
  pending: null,
  log: [],
})

const said = (state, line) => ({ ...state, log: [...state.log, line] })

/** @returns {{ state: object, effects: object[] }} */
export function decide(state, event) {
  switch (event.kind) {
    case 'ask': {
      if (state.phase === 'waiting')
        return { state: said(state, 'refused: a step is already in flight'), effects: [] }
      return {
        state: { ...said(state, `asked: ${event.words}`), phase: 'waiting', pending: event.words },
        effects: [{ kind: 'model.step', words: event.words, tools: Object.keys(state.tools) }],
      }
    }

    case 'model.replied': {
      if (state.phase !== 'waiting') return { state: said(state, 'stale reply dropped'), effects: [] }
      const effects = []
      for (const call of event.calls ?? []) {
        // The core decides WHETHER a call is lawful; the shell performs it.
        if (!state.tools[call.tool])
          effects.push({ kind: 'fault', id: call.id, text: `no tool named "${call.tool}" — held: ${Object.keys(state.tools).join(', ') || '(none)'}` })
        else effects.push({ kind: 'run', id: call.id, tool: call.tool, args: call.args })
      }
      const phase = effects.some((e) => e.kind === 'run') ? 'waiting' : 'done'
      return { state: { ...said(state, `said: ${event.text}`), phase, pending: null }, effects }
    }

    case 'ran': {
      return {
        state: said({ ...state, phase: 'done' }, `${event.id} → ${event.output}`),
        effects: [{ kind: 'record', id: event.id, output: event.output }],
      }
    }

    case 'equip': {
      // An amendment keeps what it does not name; a said absence clears.
      const tools = { ...state.tools }
      if (event.value === null) delete tools[event.name]
      else tools[event.name] = event.value
      return { state: said({ ...state, tools }, `equipped: ${event.name}`), effects: [] }
    }

    default:
      // Total: an unknown event is a recorded decision, never a crash.
      return { state: said(state, `ignored unknown event: ${event.kind}`), effects: [] }
  }
}

/** Replay: the whole history is a fold. This is why the core must be pure. */
export const replay = (events, from = initial) =>
  events.reduce((s, e) => decide(s, e).state, from)
