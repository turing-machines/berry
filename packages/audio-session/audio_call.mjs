import {connect} from './channel.mjs'

/**
 * Connect one client audio channel to a bounded conversation or dictation prompt. Send a close message to finish early.
 * @param {{mode: "conversation" | "dictation", milliseconds: number}} input
 */
export function audio_call(input, ctx) {
  if (!Number.isInteger(input.milliseconds) || input.milliseconds < 10 || input.milliseconds > 1800000 || input.milliseconds % 10 !== 0) throw new RangeError("Invalid input")
  return connect(ctx, input.milliseconds, audio => input.mode === 'dictation'
    ? ctx.call('./dictation.mjs#dictation', audio) : ctx.call('./voice.mjs#voice', audio))
}
