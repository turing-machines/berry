// The provider is the only authority on whether an input fits its context.
// Byte counts bound tokens only from above, so no local measurement can prove
// that an input does not fit; adapters translate the provider's rejection.
export function contextError(contextLength: number) {
  return {error: {
    type: 'context_length_exceeded', context_length: contextLength,
    message: `The provider rejected the full model input as exceeding the selected connection context (catalog capacity: ${contextLength} tokens). This input was not accepted for inference. Preserve the original input and completed work; do not truncate evidence, repeat completed effects or retry this unchanged request. Change only an authorized model/resource choice or a complete independently meaningful review scope. If the required input is indivisible and cannot fit, report that capacity blocker.`,
  }}
}
