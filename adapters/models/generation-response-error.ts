import {ValueBytesExceeded} from '../../runtime/memory/value.ts'
import {invalidOutputSchema, outputLengthExceeded} from '../../runtime/models/generation-result.ts'

const remedies = {
  [outputLengthExceeded]: 'The model reached its output token limit. Request a shorter answer or raise the output token limit within the model’s supported range.',
  generation_refused: 'The model declined the request. Review the request against the provider’s usage policy.',
  invalid_finish_reason: 'The model ended without a supported completion reason. Check the provider status and whether the selected model supports this operation.',
  incomplete_tool_call: 'The model returned an incomplete tool call. Check the tool definition and use a model that supports tool calls.',
  duplicate_tool_id: 'The model reused an ID for multiple tool calls. Check the provider response before resubmitting any actions.',
  invalid_assistant_message: 'The provider returned an invalid assistant message. Check the selected model’s supported content types.',
  invalid_output_json: 'The model returned invalid JSON. Check the requested output structure and the model’s structured output support.',
  invalid_output_envelope: 'Return the answer inside a JSON object with a single result field.',
  [invalidOutputSchema]: 'The answer does not satisfy the declared output schema. Check the requested fields and their types.',
}

// Only classified failures may cross into the Call outcome and logs.
// Parser and provider messages can contain the model output or user input.
export class GenerationResponseError extends Error {
  readonly reason: keyof typeof remedies

  constructor(reason: keyof typeof remedies, detail?: string) {
    super(detail ?? remedies[reason])
    this.reason = reason
  }

  static failure(error: unknown, fallback = 'invalid_generation_response'): {error: string; message: string} {
    if (error instanceof ValueBytesExceeded) error = new GenerationResponseError(outputLengthExceeded)
    return error instanceof GenerationResponseError ? {error: error.reason, message: error.message}
      : {error: fallback, message: 'The provider response could not be read. Check the selected model and provider status before submitting another request.'}
  }
}
