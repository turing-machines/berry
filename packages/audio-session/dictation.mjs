import {converse} from './conversation.mjs'

/**
 * Practice short spoken phrases using a bounded live model session, independently of a call workflow. The immediate caller lends its own admitted audio source in the original input.
 * @param {{audio: {call: string, milliseconds: number}}} input
 */
export async function dictation(input, ctx) {
  if (!Number.isInteger(input.audio.milliseconds) || input.audio.milliseconds < 10 || input.audio.milliseconds > 1800000 || input.audio.milliseconds % 10 !== 0) throw new RangeError("Invalid input")
  return converse(input, ctx, `Help the speaker practice dictation. After each complete short phrase, repeat the
words you heard once. Say when audio was unclear instead of guessing. Do not add
a conversational answer. Silence is not a request to invent words.`, {})
}
