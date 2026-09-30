// Sanitized API evidence, distinct from generated content or a Tool exception.
export type APIError = Readonly<{ error: Readonly<{
  type: 'api_error'; message: string; status: number | null; retryable: boolean; retry_after_ms: number | null
}> }>

// Attempt counts provider failures; recovery before a provider failure is zero.
export type Retry = Readonly<{ attempt: number; delay_ms: number }>

// The local owner was lost before it accepted an inference result. This says
// nothing about remote completion or billing; it is not an HTTP/API failure.
export type InterruptedInference = Readonly<{error: Readonly<{
  type: 'interrupted_inference'; message: string
}>}>
