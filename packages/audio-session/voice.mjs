import {converse} from './conversation.mjs'

/**
 * Hold one bounded audio conversation. The immediate caller lends its admitted audio call in the original input. Provider interruption may cancel this prompt's pending tool calls without undoing external effects.
 * @param {{audio: {call: string, milliseconds: number}}} input
 */
export async function voice(input, ctx) {
  if (!Number.isInteger(input.audio.milliseconds) || input.audio.milliseconds < 10 || input.audio.milliseconds > 1800000 || input.audio.milliseconds % 10 !== 0) throw new RangeError("Invalid input")
  return converse(input, ctx, `Speak clearly and briefly. Listen for the person's actual request before answering.
Use lookup when a question benefits from a separate reasoning prompt. Send the
complete question and relevant context; that prompt cannot hear this conversation.
Distinguish known facts from uncertainty. Never claim that a cancelled tool's
external effects were undone or that local audio delivery proves the person heard it.`, {lookup: input => ctx.call('lookup', input)})
}
